import { describe, expect, test } from "bun:test";
import { DUB_LANGUAGES, DUB_VOICES, dubTargetLanguageSchema, dubVoiceSchema } from "@narriflow/validators";
import { DUB_SPEECH_ATTEMPTS, DUB_SPEECH_RETAKES, dubLineSlots, dubSpeechIntent, dubSpeechIntentHash, dubTranslatedText, dubTranslationInput, dubTranslationRequestBody, parseDubTranslation, untranslatedDubLines } from "./dubbing-policy";

const segments = [
  { startSec: 0, endSec: 2, text: "It costs $20." },
  { startSec: 3, endSec: 4, text: "Really?" },
  { startSec: 9.9, endSec: 10, text: "Yes." },
];
const request = { segments, editedDurationSec: 10, sourceLanguageCode: "en", targetLanguageCode: "es" as const, voice: "marin" as const, model: "gpt-live-1.2", translationModel: "gpt-6-luna" };

describe("dub translation request", () => {
  test("a line's time runs to the next line's start, and the last one ends before the clip does", () => {
    expect(dubLineSlots(request)).toEqual([3, expect.closeTo(6.9, 6), 0]);
  });

  test("each line carries the characters the voice can say in its time, by language", () => {
    // 3 s x 15.5 characters a second x 1.15; a line with no time left still gets a few characters.
    expect(dubTranslationInput(request).map(line => line.maxChars)).toEqual([53, 122, 6]);
    expect(dubTranslationInput({ ...request, targetLanguageCode: "ja" }).map(line => line.maxChars)).toEqual([23, 53, 6]);
  });

  test("the voice's gender decides the speaker the translation is written for", () => {
    const user = (voice: "marin" | "cedar") => dubTranslationRequestBody({ ...request, voice }).input[1]!.content;
    expect(user("marin")).toContain("Speaker: female");expect(user("cedar")).toContain("Speaker: male");
    expect(user("marin")).toStartWith("Source language: en\nTarget language: neutral Latin American Spanish (es)\n");
  });

  test("every offered language has its own style note, so one speaker keeps one dialect and register", () => {
    const system = (targetLanguageCode: (typeof DUB_LANGUAGES)[number]["code"]) => dubTranslationRequestBody({ ...request, targetLanguageCode }).input[0]!.content;
    const prompts = DUB_LANGUAGES.map(({ code }) => system(code));
    expect(new Set(prompts).size).toBe(DUB_LANGUAGES.length);
    for (const prompt of prompts) expect(prompt).not.toContain("undefined");
    expect(system("es")).toContain("tú and ustedes");expect(system("ur")).toContain("Pakistani");
  });

  test("a translation keeps the caption and the spoken form of each line", () => {
    const lines = [{ id: 1, speech: "Cuesta veinte dólares.", text: "Cuesta 20 $." }, { id: 2, speech: " ¿En serio? ", text: "¿En serio?" }, { id: 3, speech: "Sí.", text: "Sí." }];
    const parsed = parseDubTranslation({ segments: lines }, segments);
    expect(parsed).toEqual([{ speech: "Cuesta veinte dólares.", text: "Cuesta 20 $." }, { speech: "¿En serio?", text: "¿En serio?" }, { speech: "Sí.", text: "Sí." }]);
    expect(dubTranslatedText(parsed!)).toBe("Cuesta 20 $. ¿En serio? Sí.");
    for (const bad of [lines.slice(1), [lines[1], lines[0], lines[2]], [lines[0], { ...lines[1], speech: " " }, lines[2]], [lines[0], { id: 2, speech: "Hola" }, lines[2]]]) {
      expect(parseDubTranslation({ segments: bad }, segments)).toBeNull();
    }
  });
});

describe("dub speech request", () => {
  test("every offered language and voice has one session, and each line is sent whole", () => {
    for (const { code } of DUB_LANGUAGES) for (const { id } of DUB_VOICES) {
      const { session, lines, listener } = dubSpeechIntent({ ...request, targetLanguageCode: code, voice: id }, [{ speech: "Hola, ¿qué tal?", text: "Hola" }]);
      expect(session).toMatchObject({ model: "gpt-live-1.2", audio: { format: { type: "audio/pcm", rate: 24_000 }, output: { voice: id } } });
      expect(session.instructions).not.toContain("undefined");expect(listener.language).toBe(code);
      for (const prompt of [lines[0]!.normal, lines[0]!.brisk]) expect(prompt).toContain("Hola, ¿qué tal?");
    }
    expect(dubTargetLanguageSchema.safeParse("nl").success).toBe(false);
    expect(dubVoiceSchema.safeParse("nova").success).toBe(false);
  });

  test("one intent names every call a dub may pay for, and its hash follows the spoken lines", async () => {
    const lines = untranslatedDubLines(request), intent = dubSpeechIntent(request, lines);
    expect(intent).toMatchObject({ attempts: DUB_SPEECH_ATTEMPTS, retakes: DUB_SPEECH_RETAKES });expect(intent.lines).toHaveLength(3);
    expect(intent.lines[0]!.normal).not.toBe(intent.lines[0]!.brisk);
    const hash = await dubSpeechIntentHash(request, lines);
    expect(await dubSpeechIntentHash(request, lines.map(line => ({ ...line, speech: `${line.speech}!` })))).not.toBe(hash);
    expect(await dubSpeechIntentHash({ ...request, voice: "ash" }, lines)).not.toBe(hash);
  });
});
