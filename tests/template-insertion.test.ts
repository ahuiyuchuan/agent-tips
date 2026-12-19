/** 变量和文件引用的选区边界回归。 @author ahui */
import { describe, expect, it } from "vitest";
import { insertReferences } from "../src/lib/references";
import { insertTemplateVariable } from "../src/lib/template-insertion";

describe("template-aware insertion", () => {
  it("replaces a selected variable name instead of nesting braces", () => {
    const once = insertTemplateVariable("前后", 1, 1, "自定义变量");
    const twice = insertTemplateVariable(
      once.text,
      once.selectionStart,
      once.selectionEnd,
      "补充需求",
    );
    expect(twice.text).toBe("前{{补充需求}}后");
  });

  it("replaces a whole selected token and preserves surrounding Unicode text", () => {
    const body = "需求😀：{{原变量}}，路径待插入";
    const start = body.indexOf("{{");
    const inserted = insertTemplateVariable(
      body,
      start,
      start + "{{原变量}}".length,
      "需求描述",
    );
    expect(inserted.text).toBe("需求😀：{{需求描述}}，路径待插入");
    expect(
      inserted.text.slice(inserted.selectionStart, inserted.selectionEnd),
    ).toBe("需求描述");
  });

  it("replaces the full variable token when inserting a file reference inside its name", () => {
    const body = "文档：{{资料路径}} 后文";
    const start = body.indexOf("资料");
    const inserted = insertReferences(body, start, start + 2, [
      "C:\\资料\\需求.md",
    ]);
    expect(inserted.text).toBe("文档：【C:\\资料\\需求.md】 后文");
    expect(inserted.text).not.toContain("{{");
  });
});

it("跨变量选区替换整个相交标记，右边界可以继续插入", () => {
  const text = "😀{{原字段?}}中{{第二项}}末";
  expect(
    insertTemplateVariable(text, text.indexOf("原"), text.indexOf("二"), "合并")
      .text,
  ).toBe("😀{{合并}}末");
  const end = text.indexOf("末");
  expect(insertTemplateVariable(text, end, end, "第三项").text).toBe(
    "😀{{原字段?}}中{{第二项}}{{第三项}}末",
  );
});
