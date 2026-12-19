//! 按当前显示器可用区安排无边框主窗口。只有首显使用推荐比例，重新激活只修正越界。
//! @author ahui
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

/// 只记录正常外框和所在工作区。系统 DPI 与页面缩放彼此独立，页面缩放不参与几何换算。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Placement {
    monitor: Option<String>,
    offset_x: i32,
    offset_y: i32,
    width: u32,
    height: u32,
    scale: f64,
    maximized: bool,
}

impl Placement {
    fn valid(&self) -> bool {
        (0.5..=8.).contains(&self.scale)
            && (100..=65536).contains(&self.width)
            && (100..=65536).contains(&self.height)
            && self.offset_x.unsigned_abs() <= 65536
            && self.offset_y.unsigned_abs() <= 65536
    }

    /// 按本次屏幕 DPI 从上次物理尺寸换算一次。显示器排列或任务栏位置变化时仍沿用相对偏移。
    fn at(&self, x: i32, y: i32, scale: f64) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
        let ratio = scale / self.scale;
        (
            PhysicalPosition::new(
                x.saturating_add((self.offset_x as f64 * ratio).round() as i32),
                y.saturating_add((self.offset_y as f64 * ratio).round() as i32),
            ),
            PhysicalSize::new(
                (self.width as f64 * ratio).round() as u32,
                (self.height as f64 * ratio).round() as u32,
            ),
        )
    }
}

/// 只更新可信状态。最大化期间保留还原尺寸，隐藏、最小化和销毁时不能记录临时矩形。
#[derive(Default)]
struct Record {
    normal: Option<Placement>,
    dirty: bool,
    warned: bool,
}

impl Record {
    fn observe(
        &mut self,
        visible: bool,
        minimized: bool,
        maximized: bool,
        normal: Option<Placement>,
    ) {
        if !visible || minimized {
            return;
        }
        if maximized {
            if let Some(last) = self.normal.as_mut() {
                self.dirty |= !last.maximized;
                last.maximized = true;
            }
        } else if let Some(next) = normal.filter(Placement::valid) {
            self.dirty |= self.normal.as_ref() != Some(&next);
            self.normal = Some(next);
        }
    }
}

/// 一个窗口最多有一个延时合并任务。关闭和隐藏同步提交最后一份可信快照，不等待计时器。
pub struct Memory {
    path: PathBuf,
    record: Mutex<Record>,
    scheduled: AtomicBool,
}

impl Memory {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("window-state.json");
        let normal = fs::metadata(&path)
            .ok()
            .filter(|m| m.is_file() && m.len() <= 4096)
            .and_then(|_| fs::read(&path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .filter(Placement::valid);
        Self {
            path,
            record: Mutex::new(Record {
                normal,
                ..Default::default()
            }),
            scheduled: AtomicBool::new(false),
        }
    }

    /// 使用同目录的新文件，避免进程中断时先截断已知可用记录。
    fn write(&self, value: &Placement) -> io::Result<()> {
        use io::Write;
        let pending = self.path.with_extension(uuid::Uuid::new_v4().to_string());
        let mut file = fs::File::create_new(&pending)?;
        let result = file
            .write_all(&serde_json::to_vec(value)?)
            .and_then(|_| file.sync_all());
        drop(file);
        let result = result.and_then(|_| fs::rename(&pending, &self.path));
        if result.is_err() {
            let _ = fs::remove_file(&pending);
        }
        result
    }

    pub fn flush(&self, app: &tauri::AppHandle) {
        let mut state = self.record.lock().unwrap_or_else(|e| e.into_inner());
        if !state.dirty {
            return;
        }
        if let Some(value) = &state.normal {
            if self.write(value).is_ok() {
                state.dirty = false;
            } else if !state.warned {
                state.warned = true;
                drop(state);
                let _ = app.emit_to(
                    "main",
                    "agent-tips:window-warning",
                    "无法保存窗口位置，请检查数据目录的写入权限。",
                );
            }
        }
    }

    /// 出厂后不把恢复前的旧尺寸重新落盘。下次手动移动或缩放时开始记录新位置。
    pub fn clear(&self) -> Result<(), String> {
        let mut state = self.record.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = fs::remove_file(&self.path) {
            if e.kind() != io::ErrorKind::NotFound {
                return Err("无法清除窗口位置，请检查数据目录权限。".into());
            }
        }
        // 当前窗口保持原样，但关闭事件重新采集到相同尺寸时不能把已清除的记录写回。
        state.dirty = false;
        state.warned = false;
        Ok(())
    }

    /// 首显前选定目标屏幕。副屏移除时保留正常尺寸并收回主屏工作区。
    pub fn prepare(&self, window: &WebviewWindow) {
        let saved = self
            .record
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .normal
            .clone();
        let monitor = saved
            .as_ref()
            .and_then(|s| s.monitor.as_ref())
            .and_then(|name| {
                window
                    .available_monitors()
                    .ok()?
                    .into_iter()
                    .find(|m| m.name() == Some(name))
            })
            .or_else(|| current_monitor(window));
        if let Some(monitor) = monitor {
            let work = monitor.work_area();
            let prior = saved
                .as_ref()
                .map(|s| s.at(work.position.x, work.position.y, monitor.scale_factor()));
            if let Some(mut placement) = apply(window, &monitor, prior) {
                placement.maximized = saved.as_ref().is_some_and(|s| s.maximized);
                let mut state = self.record.lock().unwrap_or_else(|e| e.into_inner());
                state.dirty = saved.as_ref() != Some(&placement);
                state.normal = Some(placement);
            }
        }
    }

    pub fn maximized(&self) -> bool {
        self.record
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .normal
            .as_ref()
            .is_some_and(|s| s.maximized)
    }

    /// 只在窗口事件线程查询系统几何。写盘在独立任务中合并，锁内不调用窗口线程。
    pub fn remember(&self, window: &WebviewWindow) {
        if !window.is_visible().unwrap_or(false)
            || window.is_minimized().unwrap_or(true)
            || window.is_fullscreen().unwrap_or(true)
        {
            return;
        }
        let Ok(maximized) = window.is_maximized() else {
            return;
        };
        let normal = if maximized {
            None
        } else {
            let (Some(monitor), Ok(pos), Ok(size)) = (
                current_monitor(window),
                window.outer_position(),
                window.outer_size(),
            ) else {
                return;
            };
            Some(placement(&monitor, pos, size))
        };
        let mut state = self.record.lock().unwrap_or_else(|e| e.into_inner());
        state.observe(true, false, maximized, normal);
        if !state.dirty || self.scheduled.swap(true, Ordering::AcqRel) {
            return;
        }
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(750)).await;
            if let Some(memory) = app.try_state::<Memory>() {
                memory.scheduled.store(false, Ordering::Release);
                memory.flush(&app);
            }
        });
    }
}

fn current_monitor(window: &WebviewWindow) -> Option<Monitor> {
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

fn placement(monitor: &Monitor, pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> Placement {
    let work = monitor.work_area();
    Placement {
        monitor: monitor.name().cloned(),
        offset_x: pos.x.saturating_sub(work.position.x),
        offset_y: pos.y.saturating_sub(work.position.y),
        width: size.width,
        height: size.height,
        scale: monitor.scale_factor(),
        maximized: false,
    }
}

/// 在同一物理坐标系中计算一条轴。最小值和舒适阅读上限按逻辑像素给出。
/// 返回外框起点、外框长度和最小长度；缺少当前位置时只对该轴居中。
fn axis(
    origin: i32,
    available: u32,
    scale: f64,
    current: Option<(i32, u32)>,
    ratio: f64,
    min: u32,
    max: u32,
) -> (i32, u32, u32) {
    let lower = ((min as f64 * scale).round() as u32).min(available);
    let upper = ((max as f64 * scale).round() as u32).clamp(lower, available);
    let preferred = ((available as f64 * ratio).round() as u32).clamp(lower, upper);
    let (position, length) = current.unwrap_or((origin, 0));
    let size = if length < lower {
        preferred
    } else {
        length.min(available)
    };
    let spare = (available - size) as i32;
    let start = if current.is_none() {
        origin.saturating_add(spare / 2)
    } else {
        position.clamp(origin, origin.saturating_add(spare))
    };
    (start, size, lower)
}

/// 系统负责最小化、最大化和全屏。读屏失败时沿用配置尺寸，上层仍然显示窗口。
pub fn fit(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
    {
        return;
    }
    if let (Some(monitor), Ok(pos), Ok(size)) = (
        current_monitor(window),
        window.outer_position(),
        window.outer_size(),
    ) {
        apply(window, &monitor, Some((pos, size)));
    }
}

/// 首显和激活使用相同的工作区限制，避免保存和恢复使用两种最小尺寸标准。
fn apply(
    window: &WebviewWindow,
    monitor: &Monitor,
    prior: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
) -> Option<Placement> {
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    if work.size.width == 0 || work.size.height == 0 || !scale.is_finite() || scale <= 0.0 {
        return None;
    };
    let (outer, inner) = (window.outer_size().ok()?, window.inner_size().ok()?);
    let pos = window.outer_position().ok();
    let (x, w, min_w) = axis(
        work.position.x,
        work.size.width,
        scale,
        prior.map(|(p, size)| (p.x, size.width)),
        0.786,
        900,
        1680,
    );
    let (y, h, min_h) = axis(
        work.position.y,
        work.size.height,
        scale,
        prior.map(|(p, size)| (p.y, size.height)),
        0.907,
        620,
        1080,
    );
    // 跨 DPI 移屏时，先定位再读取目标屏幕的系统边界，避免 Windows 换屏自动缩放后再放大一次。
    let target = PhysicalPosition::new(x, y);
    let (outer, inner) = if pos != Some(target) {
        let _ = window.set_position(target);
        (
            window.outer_size().unwrap_or(outer),
            window.inner_size().unwrap_or(inner),
        )
    } else {
        (outer, inner)
    };
    // set_size 作用于内容区。窗口阴影或系统边界只能扣除一次。
    let content = |a: u32, b: u32| {
        PhysicalSize::new(
            a.saturating_sub(outer.width.saturating_sub(inner.width))
                .max(1),
            b.saturating_sub(outer.height.saturating_sub(inner.height))
                .max(1),
        )
    };
    let _ = window.set_min_size(Some(content(min_w, min_h)));
    if outer.width != w || outer.height != h {
        let _ = window.set_size(content(w, h));
    }
    Some(placement(monitor, target, PhysicalSize::new(w, h)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn placement() -> Placement {
        Placement {
            monitor: Some("副屏".into()),
            offset_x: 25,
            offset_y: 50,
            width: 1500,
            height: 1000,
            scale: 1.25,
            maximized: false,
        }
    }

    #[test]
    fn negative_monitors_new_dpi_and_removed_screen_do_not_accumulate_scale() {
        let saved = placement();
        let (pos, size) = saved.at(-1920, -1200, 1.5);
        assert_eq!(pos, PhysicalPosition::new(-1890, -1140));
        assert_eq!(size, PhysicalSize::new(1800, 1200));
        let (pos, size) = saved.at(0, 0, 1.);
        assert_eq!(
            axis(0, 1024, 1., Some((pos.x, size.width)), 0.786, 900, 1680),
            (0, 1024, 900)
        );
        assert_eq!(
            axis(0, 560, 1., Some((pos.y, size.height)), 0.907, 620, 1080),
            (0, 560, 560)
        );
        let first = saved.at(-1920, 32, 1.25);
        assert_eq!(
            first,
            (
                PhysicalPosition::new(-1895, 82),
                PhysicalSize::new(1500, 1000)
            )
        );
    }

    #[test]
    fn maximize_and_hide_leave_restore_geometry_intact() {
        let mut record = Record::default();
        record.observe(true, false, false, Some(placement()));
        assert!(record.dirty);
        record.dirty = false;
        record.observe(true, false, false, Some(placement()));
        assert!(!record.dirty);
        record.observe(true, false, true, None);
        record.observe(
            false,
            false,
            false,
            Some(Placement {
                width: 1920,
                ..placement()
            }),
        );
        record.observe(
            true,
            true,
            false,
            Some(Placement {
                offset_y: -32000,
                ..placement()
            }),
        );
        record.observe(
            true,
            false,
            false,
            Some(Placement {
                height: 1,
                ..placement()
            }),
        );
        assert_eq!(
            record.normal,
            Some(Placement {
                maximized: true,
                ..placement()
            })
        );
        record.observe(true, false, false, Some(placement()));
        assert_eq!(record.normal, Some(placement()));
    }

    #[test]
    fn damaged_or_missing_memory_falls_back_and_next_write_is_consistent() {
        let dir = std::env::temp_dir().join(format!("agent-tips-window-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let memory = Memory::load(&dir);
        assert!(memory.record.lock().unwrap().normal.is_none());
        fs::write(&memory.path, b"invalid").unwrap();
        assert!(Memory::load(&dir).record.lock().unwrap().normal.is_none());
        memory
            .write(&Placement {
                offset_x: i32::MIN,
                ..placement()
            })
            .unwrap();
        assert!(Memory::load(&dir).record.lock().unwrap().normal.is_none());
        memory
            .write(&Placement {
                maximized: true,
                ..placement()
            })
            .unwrap();
        assert!(Memory::load(&dir).maximized());
        memory.clear().unwrap();
        fs::remove_dir(&dir).unwrap();
        assert!(memory.write(&placement()).is_err());
    }
    #[test]
    fn work_areas_and_user_sizes() {
        assert_eq!(axis(0, 1920, 1.0, None, 0.786, 900, 1680), (205, 1509, 900));
        assert_eq!(axis(0, 1032, 1.0, None, 0.907, 620, 1080), (48, 936, 620));
        for (w, h) in [
            (1280, 720),
            (1366, 768),
            (1440, 900),
            (1536, 864),
            (1600, 900),
            (1920, 1080),
            (1920, 1200),
            (2560, 1440),
            (3840, 2160),
            (5120, 1440),
            (1080, 1920),
        ] {
            for scale in [1.0, 1.25, 1.5, 1.75, 2.0] {
                for (origin, len, ratio, min, max) in [
                    (-w + 48, (w - 48) as u32, 0.786, 900, 1680),
                    (48, h - 48, 0.907, 620, 1080),
                ] {
                    let (p, s, m) = axis(origin, len, scale, None, ratio, min, max);
                    assert!(
                        p >= origin && p + s as i32 <= origin + len as i32 && s >= m && s <= len
                    );
                    assert_eq!(
                        axis(origin, len, scale, Some((p, s)), ratio, min, max),
                        (p, s, m)
                    );
                    assert_eq!(
                        axis(origin, len, scale, Some((i32::MIN, 1)), ratio, min, max),
                        (origin, s, m)
                    );
                    assert_eq!(
                        axis(
                            origin,
                            len,
                            scale,
                            Some((i32::MAX, len + 55)),
                            ratio,
                            min,
                            max
                        ),
                        (origin, len, m)
                    );
                }
            }
        }
        assert_eq!(
            axis(-1920, 1920, 1.0, Some((-1700, 1234)), 0.786, 900, 1680),
            (-1700, 1234, 900)
        );
    }
}
