//! 按当前显示器可用区安排无边框主窗口。只有首显使用推荐比例，重新激活只修正越界。
//! @author ahui
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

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
pub fn fit(window: &WebviewWindow, first: bool) {
    if window.is_minimized().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
    {
        return;
    }
    let Some(monitor) = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
    else {
        return;
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    if work.size.width == 0 || work.size.height == 0 || !scale.is_finite() || scale <= 0.0 {
        return;
    }
    let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) else {
        return;
    };
    let pos = window.outer_position().ok();
    let prior = pos.filter(|_| !first);
    let (x, w, min_w) = axis(
        work.position.x,
        work.size.width,
        scale,
        prior.map(|p| (p.x, outer.width)),
        0.786,
        900,
        1680,
    );
    let (y, h, min_h) = axis(
        work.position.y,
        work.size.height,
        scale,
        prior.map(|p| (p.y, outer.height)),
        0.907,
        620,
        1080,
    );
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
    let target = PhysicalPosition::new(x, y);
    if pos != Some(target) {
        let _ = window.set_position(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
