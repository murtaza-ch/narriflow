# Final review: fable

## Verdict

Not yet, by a small margin. Of 78 pieces I would publish 38 untouched, change a line in 35 and refuse 5. Fix cause 1 first: a quote card that puts one person's words under another person's name.

## Taste

| video | format | rating | why |
|---|---|---|---|
| en-film | quote cards | no | Ashley's "eliminating Abby" line is credited to Hannah |
| en-mrbeast | quote cards | no | A contestant's "only one way to live together" line is credited to Jeff |
| hi-ashoka | x thread, newsletter | no | The Rothschild Waterloo legend and "Illuminati वाली कहानी" go out under the show's name |
| en-film | x thread | no | "Then Chris and Sarah were down." Ends "we were down to six" |
| en-film | blog, linkedin | light | "get them up the curve"; "called the taken contestants back" |
| en-altman | blog, linkedin | light | "Raj asked" four times; "A few minutes earlier, Raj had asked" |
| en-altman | x thread, cards | light | Retention told three times; "The joke of this is like" |
| en-gannon | blog, newsletter | light | Blog's second half is the LinkedIn post; "hard to find" never said |
| en-gannon | cards | light | "You guys had a pivot point in your life, and"; "And then stay in your own lane." |
| en-gemini | x thread, notes, cards | light | Thread never says why the neck matters; "only six inches"; nameless card |
| en-houser | blog, linkedin | light | Blog stops at the fear and drops "Now it's working"; "once had a baby who had just died" |
| en-houser | newsletter, notes | light | "Lex asked", "Lex wondered"; two chapter titles (below) |
| en-keke | x thread, notes | light | Thread ends on Cinderella; title says "she", summary "I" |
| en-mrbeast | blog, newsletter, notes | light | Title Case; "What happened next stayed with me."; "Jimmy estimated" |
| en-xiaomi | x thread, cards | light | Last post is a spec tacked on; "IPhone Duo"; "First of all," |
| es-proposito | linkedin, cards | light | The thread again, nearly word for word; "Qué bien. Mañana es lunes" |
| fr-fuseaux | newsletter, notes | light | "il fallait donc composer avec ces heures"; "partenaires commerciaux de l'Australie" |
| hi-ashoka | blog, linkedin | light | "Kar के मुताबिक" five times; LinkedIn retells the blog |
| hi-story | blog, x thread | light | Opening confuses; "RJ कार्तिक की कहानी में" in a solo video |
| ur-k2 | blog, newsletter | light | "کلاؤڈ Code" for Claude Code; scene stops at the walk; quote "digest ہو ہوا" |
| ur-k2 | notes, cards | light | First chapter is 19 minutes; one card in Roman Urdu |

## Truth: houser, gannon, keke, gemini-man

No serious errors. Minor ones:

- gemini show notes: "a little girl was only six inches from the target". Passage 38 says she was "right next to him"; six inches is how far off the shot could be.
- gannon newsletter: subject "The first Outback was hard to find". Passage 55 says little traffic and an unknown name.
- houser chapters: 1:02:52 "Leaving Rockstar behind" is about letting go of GTA (passages 386 to 391); leaving Rockstar is 1:59:30 (passage 802), titled "Growing through two decades". 0:00 "A great game's ingredients" is the montage (passages 1 to 9).
- keke: none.

## Causes

1. **Cards named from a shared label.** `content-suite-writer.ts:154` names a card from the editor's label-to-person list, but a small label holds several voices: S5 is Hannah and Ashley (5.7% of the words), S6 is Jeff and a contestant (1.4%). Name a card only when its label holds at least 10% of the words; otherwise leave it nameless. Cut "or empty when that label holds several voices there" from the quotes prompt.
2. **One story, two writers.** The editor gave the same lead twice in 6 of 13 videos (gannon story 8, xiaomi 1, es 2, ashoka 4, k2 4, keke 3) while gannon's saddle and limousine stories went unused. "Give the four different leads" at `content-suite-prompts.ts:157` comes last and loses to the criteria before it. Enforce it in `assignedStories`: a repeated lead takes the best unused story. Cut the sentence.
3. **Card lead-ins.** `:134` says "the line starts where a sentence starts", so cards open with "And", "First of all,", "Y es que". Change to: starts at the first word of the thought, after any "And" or "First of all".
4. **Solo show notes in third person.** `:112` "saying who and what" and `:116` '"she said" is only for opinions' are written for interviews. Change to "saying what it is about, in the voice above" and "name a speaker only for another person's opinion". Cut "A disputed claim stays with the person who made it".
5. **Interview walk-throughs.** `:55` "The host's real questions and reactions are good material" produces "Raj asked". Change to: one host question, where the answer needs it.
6. **Conspiracy stories.** `:152` did not stop the editor ranking Illuminati first. Make it concrete: "a secret society, or a named family or group secretly steering money, wars or governments".
7. **"IPhone".** `content-suite-recording.ts:188` capitalises the first letter of every card. Skip when the second letter is a capital.
