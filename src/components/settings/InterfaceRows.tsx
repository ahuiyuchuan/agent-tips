/**
 * 通用设置复用分段控件及菜单。缩放、密度、启动页均只在此设备保存。
 * @author ahui
 */
import {
  changeInterface,
  levels,
  useInterfacePrefs,
  zoomTo,
} from "../../lib/interfacePrefs";
import { HelpTip } from "../ui/HelpTip";
import { SegmentedControl } from "../ui/segmented-control";
import { Select } from "../ui/select";
import { WindowPreferences } from "./WindowPreferences";

/** 系统登记由原生入口核实，不从个人备份读入托盘或开机启动状态。 */
export function InterfaceRows({ busy }: { busy: boolean }) {
  const prefs = useInterfacePrefs();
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
        <div className="grow flex gap-1 items-center">
          <strong>界面缩放</strong>
          <HelpTip title="界面缩放">
            只缩放本应用，可与 Windows 显示缩放叠加。按 Ctrl + 0 恢复 100%。
          </HelpTip>
        </div>
        <Select
          className="interface-choice"
          label="界面缩放"
          disabled={busy}
          value={String(prefs.zoom)}
          options={levels.map((v) => [String(v), v + "%"])}
          onChange={(v) =>
            void zoomTo(levels.find((x) => x === Number(v)) ?? 100)
          }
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
