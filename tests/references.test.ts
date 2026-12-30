/**
 * 使用合成路径验证引用的文本边界，不访问用户文件。
 * @author ahui
 */
import { it, expect } from "vitest";
import {
  references,
  pathsIn,
  insertReferences,
  replaceReference,
} from "../src/lib/references";
import { compose, materialIssue } from "../src/lib/prompts";
import { defaults } from "../src/data/defaults";

const doc = "D:\\资料\\说明 文档 (2) $&.md";
const pic = "C:/图/【原型】{{版本}}.png";

it("独立路径、中文括号、引号、Markdown 引用维持位置和首见顺序", () => {
  const text = [
    "  " + doc + "  ",
    "【" + doc + "】",
    "插图 <" + pic + ">",
    '"' + doc + '"',
    "![](" + doc + ")",
    "[截图](<" + pic + ">)",
  ].join("\r\n");
  const refs = references(text);
  expect(refs.map((r) => text.slice(r.start, r.end))).toEqual([
    doc,
    doc,
    pic,
    doc,
    doc,
    pic,
  ]);
  expect(pathsIn(text)).toEqual([doc, pic]);
  expect(
    pathsIn(
      "https://example.invalid/x.png\n相对路径/test.md\n\\\\example.invalid\\share\\demo.png\nC:demo.md",
    ),
  ).toEqual([]);
});
it("光标处插入多个文件，取消、重复项和路径内变量均不污染模板", () => {
  const { text, caret } = insertReferences("前选区后", 1, 3, [doc, pic, pic]);
  expect(text).toBe("前【" + doc + "】\n<" + pic + ">后");
  expect(text.slice(caret)).toBe("后");
  expect(insertReferences("原文", 0, 2, [])).toEqual({
    text: "原文",
    caret: 2,
  });
  const body = text + "\n{{版本}}";
  const result = compose([{ ...defaults.prompts[0], body }], { 版本: "正式" });
  expect(result.text).toBe(text + "\n正式");
  expect(compose([{ ...defaults.prompts[0], body: text }], {}).fields).toEqual(
    [],
  );
});
it("重连只更换同一路径，移除清理链接语法并保留旁边原文", () => {
  const source =
    "甲【" +
    doc +
    "】乙 [" +
    doc +
    "](" +
    doc +
    ")丙 ![图](" +
    doc +
    ")丁【D:/其他.md】";
  const updated = replaceReference(source, doc, pic);
  expect(references(updated).map((r) => r.path)).toEqual([
    pic,
    pic,
    pic,
    "D:/其他.md",
  ]);
  expect(updated).toContain("[" + doc + "](" + pic + ")");
  expect(replaceReference(updated, pic, "")).toBe("甲乙 丙 丁【D:/其他.md】");
  expect(replaceReference(source, doc, "")).toBe("甲乙 丙 丁【D:/其他.md】");
});

it("文件、目录与允许网址的字段共用类型规则，普通自定义、相对位置和可选空白保留", () => {
  const template = {
    ...defaults.prompts[0],
    body: "{{说明文档路径?}}\n{{资料目录?}}\n{{规范参考资料?}}\n{{复现证据?}}\n{{文档?}}",
  };
  const url = "https://example.invalid/docs";
  const valid = compose([template], {
    说明文档路径: " docs/规格.md ",
    资料目录: "  ",
    规范参考资料: url,
    复现证据: "点击保存后出现错误",
    文档: url,
  });
  expect(valid.errors).toEqual([]);
  expect(valid.text).toContain(" docs/规格.md ");
  expect(compose([template], { 资料目录: url }).issue).toMatchObject({
    target: "field",
    field: "资料目录",
  });
  expect(compose([template], { 说明文档路径: url }).issue).toMatchObject({
    target: "field",
    field: "说明文档路径",
  });
  expect(compose([template], { 规范参考资料: "https://" }).errors[0]).toContain(
    "HTTP",
  );
  const data = compose([template], {
    资料目录: "D:/目录",
    说明文档路径: "【D:/甲】【D:/乙】",
  });
  expect(
    materialIssue(
      data,
      new Map([
        ["D:/甲", "file"],
        ["D:/乙", "folder"],
      ]),
    ),
  ).toMatchObject({ field: "说明文档路径" });
  expect(materialIssue(data, new Map([["D:/目录", "file"]]))).toMatchObject({
    field: "资料目录",
  });
  expect(materialIssue(data, new Map([["D:/目录", "denied"]]))).toBeUndefined();
});
