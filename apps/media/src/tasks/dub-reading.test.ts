import { describe, expect, test } from "bun:test";
import { dubHearingFaults, dubReadingMatches } from "./dub-reading";

describe("dubReadingMatches", () => {
  test("accepts the line whatever its punctuation, case and spacing", () => {
    expect(dubReadingMatches("¿Te lo puedes creer?", "¡te lo puedes creer")).toBe(true);
    expect(dubReadingMatches("ブロードウェイで『シンデレラ』を演じていた時", "ブロードウェイで「シンデレラ」を演じていた時。")).toBe(true);
    expect(dubReadingMatches("وكان مرسلا إلى بريد العمل، إلى بريدي أنا.", "وكان مرسلاً إلى بريد العمل، إلى بريدي أنا.")).toBe(true);
  });

  test("refuses added, reworded, skipped and answered lines", () => {
    // Real misreadings from the 2026-12-23 voice tests.
    expect(dubReadingMatches("سألني بريد إن كنت أريد شراءها.", "حسناً، سأقرأها كما هي وبأسلوب طبيعي وواضح.سألني بريد إن كنت أريد شراءها.")).toBe(false);
    expect(dubReadingMatches("うまくいけば価値があるとは分かってた。でも誰も本気にしなかった。", "うまくいくって、その価値があるって分かってたんだ。でも、誰も本気にしなかった。")).toBe(false);
    expect(dubReadingMatches("Do you really think this is possible?", "Yes, I think it is possible!")).toBe(false);
    expect(dubReadingMatches("Do you really think this is possible?", "")).toBe(false);
  });

  test("a line with digits cannot be compared, only required to be spoken", () => {
    expect(dubReadingMatches("It costs $20 a month.", "It costs twenty dollars a month.")).toBe(true);
    expect(dubReadingMatches("It costs $20 a month.", " ")).toBe(false);
  });
});

describe("dubHearingFaults", () => {
  test("a take that says the line has no faults, however the transcriber spells it", () => {
    expect(dubHearingFaults("¿Te lo puedes creer?", "Te lo puedes creer.")).toBe(0);
    expect(dubHearingFaults("ہمیں پتا تھا یہ چل گیا تو کام آئے گا۔", "ہمیں پتہ تھا، یہ چل گیا تو کام آئے گا")).toBe(0);
    expect(dubHearingFaults("Es kostet zwanzig Dollar im Monat.", "")).toBe(0);
  });

  test("Urdu that comes back in Devanagari cannot be compared", () => {
    expect(dubHearingFaults("ہمیں پتا تھا یہ چل گیا تو کام آئے گا۔", "हमें पता था यह चल गया तो काम आएगा")).toBe(0);
  });

  test("a short line said as another word is a fault, and digits spelled out are not", () => {
    expect(dubHearingFaults("Hello.", "Thanks.")).toBeGreaterThan(0);
    expect(dubHearingFaults("5555555555", "five five five five five five five five five five")).toBe(0);
  });

  test("a transcript that never stops is measured, not a crash", () => {
    expect(dubHearingFaults("Hi.", "ha ".repeat(80_000))).toBeGreaterThan(0);
  });

  test("a stray sound, a cut ending, an added sentence and other words are faults", () => {
    // The kinds of fault found by ear in the 2026-12-23 voice tests.
    expect(dubHearingFaults("È come un computer.", "Wow. È come un computer.")).toBeGreaterThan(0);
    expect(dubHearingFaults("Itu seperti komputer.", "Itu seperti komputer. Hah.")).toBeGreaterThan(0);
    expect(dubHearingFaults("それでも全部うまくいったのは驚きです。", "それでも全部うまくいったの")).toBeGreaterThan(0);
    expect(dubHearingFaults("Nadie nos tomaba en serio.", "Nadie nos tomaba en serio. Y entonces todo cambió.")).toBeGreaterThan(dubHearingFaults("Nadie nos tomaba en serio.", "Nadie nos tomaba en serio, wow."));
    expect(dubHearingFaults("We never turn it off.", "We always leave it running.")).toBeGreaterThan(0);
  });
});
