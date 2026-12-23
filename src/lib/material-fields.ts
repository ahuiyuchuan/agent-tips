/**
 * 内置模板中经逐项核对后允许选择本地资料的字段。未知变量继续使用普通文本输入。
 * @author ahui
 */
export type MaterialFieldKind =
  "file" | "folder" | "material" | "materialOrUrl";

export const materialFieldKinds: Readonly<Record<string, MaterialFieldKind>> = {
  说明文档路径: "file",
  需求文档路径: "file",
  资料目录: "folder",
  样式规范链接: "materialOrUrl",
  规范参考资料: "materialOrUrl",
  文档位置: "materialOrUrl",
  参考页面: "materialOrUrl",
  复现依据: "materialOrUrl",
  复现证据: "materialOrUrl",
  对接规范路径: "materialOrUrl",
  开发经验文档: "materialOrUrl",
};

/** 只有协议清单内的完整键能打开选择器，自定义相似名称不会继承权限。 */
export function isMaterialField(name: string) {
  return Object.hasOwn(materialFieldKinds, name);
}

/** 字段类型提示与错误沿用同一规则。复现文字、仓库相对位置等旧输入仍作为原文保留。 */
export function materialHint(name: string, kind: MaterialFieldKind) {
  if (kind === "folder") return "此字段只接受文件夹";
  if (kind === "file") return "此字段只接受文件";
  return (
    "可选择文件或文件夹" +
    (kind === "materialOrUrl" ? "，也可以粘贴网址" : "") +
    (["复现依据", "复现证据"].includes(name) ? "或填写复现说明" : "")
  );
}
