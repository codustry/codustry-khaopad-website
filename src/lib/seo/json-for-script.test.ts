import { describe, expect, it } from "vitest";
import { jsonForScript } from "./index";

describe("jsonForScript", () => {
  it("escapes every '<' so no spelling of </script can close the tag", () => {
    for (const title of [
      "x</script><img src=x onerror=alert(1)>",
      "x</script/><img src=x>",
      "x</SCRIPT ><img src=x>",
      "<!--<script>",
    ]) {
      const out = jsonForScript({ headline: title });
      expect(out).not.toContain("<");
      expect(out).not.toContain(">");
      expect(JSON.parse(out)).toEqual({ headline: title });
    }
  });

  it("escapes & and the JS line terminators U+2028 / U+2029", () => {
    const out = jsonForScript({ a: "x & y    " });
    expect(out).toBe('{"a":"x \\u0026 y \\u2028 \\u2029"}');
    expect(JSON.parse(out)).toEqual({ a: "x & y    " });
  });
});
