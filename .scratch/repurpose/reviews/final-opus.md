# Final review: opus

**Not yet, but close.** 78 pieces: 34 as is, 37 light edit, 7 no. The prose mostly reads as written by a person. What blocks shipping is words and events given to the wrong person.

## Taste

| video | format | verdict | why |
|---|---|---|---|
| ur-k2 | newsletter | no | One man split into two; stops before the story happens |
| ur-k2 | blog, X | light edit | "کلاؤڈ Code" reads as "Cloud Code" |
| ur-k2 | show notes | light edit | Chapters, "یونیلور", an invented name |
| ur-k2 | quotes | light edit | "تو وہ تو جا سکتے easily"; one card romanised |
| hi-story | blog | light edit | "उसने लगातार प्रयास करना सीखा है" sounds as if the thief learned |
| hi-story | X | light edit | "RJ कार्तिक की कहानी में" on his own account |
| hi-story | show notes, quotes | light edit | Unsupported takeaway; card 1 is the monk's line |
| hi-ashoka | X | no | Hook is the Rothschild-Waterloo legend, an antisemitic myth |
| hi-ashoka | quotes | no | "मतलब क्योंकि कहते हैं ना": limp fragments |
| hi-ashoka | blog, LinkedIn | light edit | Same Rockefeller story twice |
| hi-ashoka | newsletter, show notes | light edit | Conspiracy tales |
| es | X, LinkedIn | light edit | Nearly the same post |
| es | show notes, quotes | light edit | "Cómo encontrar mi propósito" should be "encontré"; "Mañana es lunes" needs the talk |
| en-film | quotes | no | Wrong name; "eliminate Nolan's mom" |
| en-film | LinkedIn, newsletter | light edit | "tried again tomorrow" |
| en-film | blog, X, show notes | light edit | Blog and X run out; sponsors under Mentioned |
| en-altman | X, LinkedIn | light edit | X ends limply; LinkedIn has two subjects |
| en-gannon | blog, quotes | light edit | Blog drifts into LinkedIn's story; "And then stay in your own lane" |
| en-gemini | LinkedIn | no | A film scene retold to professionals |
| en-gemini | newsletter, show notes | light edit | Unclear "he"; "six inches from the target" was the possible miss, not the girl's distance |
| en-houser | LinkedIn, quotes | light edit | "once had a baby who had just died"; "The never right outcome" |
| en-keke | LinkedIn, newsletter | light edit | LinkedIn stops dead; newsletter mostly copies the speech |
| en-mrbeast | quotes | no | Peace quote credited to Jeff |
| en-mrbeast | show notes | light edit | "Jimmy estimated" in an "I" piece |
| en-xiaomi | X, show notes, quotes | light edit | Tacked-on ending; "MKBHD says"; "IPhone" |
| fr | quotes | no | Facts, not quotes |
| fr | blog, show notes | light edit | Blog ends on a clock sum; "partenaires commerciaux de l'Australie" |

## Truth, my four videos

**Serious**
- **ur newsletter:** says Ali Gul Pir never took LSD, then gives the trip to "ایک اور ساتھی". Both are him. The "never" was his answer when Mooroo offered the strip (391); he then took it (407-410), and Mooroo calls him گل throughout (436, 444).
- **ur blog, X:** "کلاؤڈ" is Claude (673, 681).
- **ur chapters:** 2:00:45 "content کی دوڑ سے وقفہ" opens on a lost channel and a ransom (1175-1188); the subject returns at 2:02:36 (1202). 27:30 "LSD" opens on an awkward comedian; LSD starts at 29:24 (385-391).
- **en-film quote:** "adrenaline… eliminating Abby" is Ashley (100, 107), not Hannah.

**Minor**
- ur: 15 days is the whole trip with flights, not the way "to" base camp (126-128). 0:00 "K2" is a montage; K2 starts near 4:37. "علی سدپارہ" is never said.
- ur blog: the jobs question (668) is credited to Ali Gul Pir, but S1 also says "we learned from Ali Gul Pir" (314). Unproven.
- hi: nobody says giving a wrongdoer a chance is "जरूरी"; the king simply gave one (11).
- es: 10:27 "El reto" opens on crying in class; the challenge comes at 11:02 (22).

The Spanish blog and newsletter and the Hindi newsletter read as native.

## Causes and smallest fixes

1. **A mixed label becomes a name.** The editor gave S5 to Hannah, S6 to Jeff, S1 to Ali Gul Pir. `named()` in `content-suite-writer.ts` prints that on cards. (Jeff's line, mrbeast 91, belongs to a contestant: Jimmy's next words are "these two… countries".) In `named()`, when `kind` is `solo`, name only the label with the most words. In the editor prompt, replace "Labels are the speaker labels they talk under" with "Give a label only when that person alone talks under it".
2. **Long stories lose their ending.** `handedPassages` stops 30 passages in, and quick talk has tiny passages. The LSD story runs 387-489 (2,600 words); the writer got 386-420, and the breakdown is at 444. Cap at about 2,700 words instead.
3. **Two writers get one story.** Eight of 13 briefs did this. In `assign`, cut "unless what is left is too thin to hold a piece on its own"; write "Give a story to two writers only when you found fewer than four".
4. **Brands are transliterated.** The editor's `names` held کلاؤڈ and یونیلور. Change "the way they are usually written" to "in their owner's own letters (Claude, Unilever)".
5. **"IPhone":** `quoteForCard` capitalises every first letter. Skip words with a later capital.

**Cut:** "or when you know the name well" from `names`; it permits names nobody said.

## Verdict

**Not yet.** Change first: the speaker names (fix 1). After fixes 1 and 2, rerun ur-k2, en-film and en-mrbeast, then ship.
