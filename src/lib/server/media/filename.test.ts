import { describe, expect, it } from "vitest";
import { asciiFilename, displayFilename } from "./filename";

describe("displayFilename", () => {
  it("keeps Thai letters, vowels and tone marks", () => {
    expect(displayFilename("ทดสอบ-รูปภาพ-ผ้าคราม.jpg")).toBe(
      "ทดสอบ-รูปภาพ-ผ้าคราม.jpg",
    );
  });

  it("replaces path separators and control characters", () => {
    expect(displayFilename("../a/b\\c\u0000.pdf")).toBe("_a_b_c_.pdf");
  });

  it("never returns an empty name", () => {
    expect(displayFilename("   ")).toBe("upload.bin");
  });
});

describe("asciiFilename", () => {
  it("gives a Thai name a plain ASCII key name, keeping the extension", () => {
    expect(asciiFilename("ผ้าคราม.JPG")).toBe("file.jpg");
    expect(asciiFilename("ผ้าคราม-indigo 01.jpg")).toBe("-indigo_01.jpg");
  });
});
