-- Speech cleanup v2 (plan A1, A2): measured pauses on Source Audio and Scribe
-- audio events on the Transcript. Both nullable: null means not measured.
ALTER TABLE "SourceAudio" ADD COLUMN "pauseRanges" JSONB;
ALTER TABLE "Transcript" ADD COLUMN "audioEventsJson" JSONB;
ALTER TABLE "SourceAudio" ADD CONSTRAINT "SourceAudio_pauseRanges_array"
  CHECK ("pauseRanges" IS NULL OR jsonb_typeof("pauseRanges") = 'array');
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_audioEventsJson_array"
  CHECK ("audioEventsJson" IS NULL OR jsonb_typeof("audioEventsJson") = 'array');
