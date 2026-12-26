import { describe, expect, it } from "vitest";
import { cdata, escapeXml } from "./xml";

describe("RSS XML helpers", () => {
  it("cdata splits a literal ]]> so the section cannot end early", () => {
    const out = cdata("<div>x ]]> <item>y</item></div>");
    expect(out).toBe("<![CDATA[<div>x ]]]]><![CDATA[> <item>y</item></div>]]>");
    // Only the wrapper's own terminator closes the last section.
    expect(out.endsWith("]]>")).toBe(true);
    expect(out.match(/\]\]>/g)).toHaveLength(2);
  });

  it("strips XML-illegal control characters", () => {
    expect(cdata("a\u0000b\u000bc\u001fd\ttab\nlf")).toBe(
      "<![CDATA[abcd\ttab\nlf]]>",
    );
    expect(escapeXml("a\u0001<b>&\"'")).toBe("a&lt;b&gt;&amp;&quot;&apos;");
  });
});
