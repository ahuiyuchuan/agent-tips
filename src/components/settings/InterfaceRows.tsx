/**
 * 通用设置复用分段控件及菜单。缩放、密度、启动页均只在此设备保存。
 * @author ahui
 */
import {
  changeInterface,
  levels,
  useInterfacePrefs,
  useZoomNotice,
  zoomTo,
} from "../../lib/interfacePrefs";
import { HelpTip } from "../ui/HelpTip";
import { SegmentedControl } from "../ui/segmented-control";
import { Select } from "../ui/select";
import { WindowPreferences } from "./WindowPreferences";

/** 系统登记由原生入口核实，不从个人备份读入托盘或开机启动状态。 */
export function InterfaceRows({ busy }: { busy: boolean }) {
  const prefs = useInterfacePrefs();
  const notice = useZoomNotice();
  return (
    <>
      <div className="setting-row">
        <div className="grow flex gap-1 items-center">
          <strong>界面密度</strong>
          <HelpTip title="界面密度">
            舒适模式会增大文字、行距和控件，不改变窗口大小。
          </HelpTip>
        </div>
        <SegmentedControl
          label="界面密度"
          size="sm"
          className="filters"
          value={prefs.density}
          items={
            [
              { value: "compact", label: "紧凑", disabled: busy },
              { value: "comfortable", label: "舒适", disabled: busy },
            ] as const
          }
          onValueChange={(density) => changeInterface({ density })}
        />
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="flex gap-1 items-center">
            <strong>界面缩放</strong>
            <HelpTip title="界面缩放">
              只缩放本应用，可与 Windows 显示缩放叠加。按 Ctrl + 0 恢复 100%。
            </HelpTip>
          </div>
          {notice && (
            <p role="status" className="danger text-caption">
              {notice}
            </p>
          )}
        </div>
        <SegmentedControl
          size="sm"
          className="filters"
          label="界面缩放"
          value={String(prefs.zoom)}
          items={levels.map((value) => ({
            value: String(value),
            label: value + "%",
            disabled: busy,
          }))}
          onValueChange={(value) => {
            const target = levels.find((level) => String(level) === value);
            if (target) void zoomTo(target);
          }}
          onRepeat={() => void zoomTo(prefs.zoom)}
        />
      </div>
      <div className="setting-row">
        <strong className="grow">启动页面</strong>
        <Select
          className="interface-choice"
          label="启动页面"
          disabled={busy}
          value={prefs.resume ? "last" : "workspace"}
          options={[
            ["workspace", "快捷组合"],
            ["last", "上次使用页面"],
          ]}
          onChange={(v) => changeInterface({ resume: v === "last" })}
        />
      </div>
      <WindowPreferences busy={busy} />
    </>
  );
}
