-- Speech cleanup v2: Pause Ranges replace the FFmpeg quiet-range measurement.
-- Apply only together with the code that no longer reads or writes it.
ALTER TABLE "SourceAudio" DROP CONSTRAINT "SourceAudio_quietRanges_array";
ALTER TABLE "SourceAudio" DROP COLUMN "quietRanges";
