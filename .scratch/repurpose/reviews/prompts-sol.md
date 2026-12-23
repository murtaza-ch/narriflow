# [Repurpose prompt review](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/reviews/prompts-sol.md)

## 1. Verdict

I’d post a few of the Terra drafts. I’d review the set before publishing it under my name.

**Best is the Keke Palmer blog.** “My son slapped me in the face one last time, then fell asleep in my arms.” The next scene pays it off. She lies down for an hour and can’t sleep either. “I wasn't trying to be exceptional. I was trying to be reliable.” That sounds like Palmer because it comes straight from her talk. The shipped blog opens with a generalization about success. Luna with the full transcript uses third person for the same solo talk, even in the thread. [Terra blog](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/en-keke-13m.md)

**Worst is the Ashoka blog.** “सम्राट अशोक के नौ secret agents थे, जिन्हें अलग-अलग विषयों की गुप्त शिक्षा दी गई थी।” The show states the claim as history before naming the guest in the next sentence. Then it stacks two more extraordinary stories. The shipped version signals that these are claims, even though its prose is less lively. [Terra blog](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/hi-ashoka-37m.md) · [Shipped blog](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/baseline/hi-ashoka-37m.md)

## 2. What gives the machine away

- The Altman newsletter goes “Sam Altman told Raj,” “The other danger he named,” “Raj had asked Altman,” then “Altman said.” It follows the interview agenda. Gannon’s LinkedIn shows a better way. “Tim Gannon couldn’t get the ceiling fans to turn at the same speed, and the petty cash was off.” It ends on his choice between balanced petty cash and a Bloomin’ Onion. The scene makes the argument. [Altman](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/en-altman-68m.md) · [Gannon](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/en-gannon-54m.md)
- Altman’s thread opens with “the default response was strong skepticism.” Its next two posts restate his test. The last finally gives the two outcomes that make the test interesting. Luna with the full transcript finds a stronger opening in the 5% retention figure. The film thread already opens well with 1,500 drones. “We were down to six” ends it on a fact unrelated to the display. [Full-transcript Altman](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-luna-full-low/en-altman-68m.md) · [Terra film](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/en-film-18m.md)
- The same guest becomes “अभिषेक Kar” and “Abhishek Kar” across the Hindi set. Terra’s Urdu newsletter uses “مورو” while its thread uses “Mooroo” and its notes open “Triple Trouble Podcast mein Mooroo K2 base camp ke safar.” Luna’s edited Urdu notes use Urdu script. Its edited Hindi LinkedIn is entirely in English. The language decision needs to be shared across calls. [Terra Urdu](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-terra-edited-low/ur-k2-131m.md) · [Luna Hindi](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/out/v1-luna-edited-low/hi-ashoka-37m.md)
- “Mentioned” gives Gannon 50 entries and Mooroo 54. It treats “Golden Gate Bridge” and “WinRAR” as reading-list items. The Altman card “The more times that you've been right … the harder this is to get” leaves the reader guessing what “this” means. “My meta advice to founders is listen to less advice” can stand alone.

## 3. Accuracy

- **Ashoka blog.** “सम्राट अशोक के नौ secret agents थे” is Kar’s claim in passage 159 (“सम्राट अशोका जी के नौ secret agents थे।”). His Pasteur story starts “In fact, ऐसा कहा जाता है” in 160. Keep the claim and the hearsay attached from the first line. The Rockefeller LinkedIn opener, “John D. Rockefeller की employees के साथ नाचते हुए तस्वीरें हर जगह छपने लगीं,” does the same. Passage 157 is Kar’s account, “हर जगह तस्वीर छप रही थी,” with no independent confirmation in the recording. [Transcript](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/data/hi-ashoka-37m.txt:159)
- **Ashoka cards.** “उन्होंने ही कहा था। Information.” is marked OK and credited to Kar at passage 90. The words are split between Kar in 92 (“उन्होंने ही कहा था।”) and the host in 93 (“Information.”). The card indexed to 160, “सम्राट अशोका जी के नौ secret agents थे।”, is from 159. The check searches the whole transcript, so it can accept both mistakes. [Transcript](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/data/hi-ashoka-37m.txt:94) · [Renderer](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/run.ts:22)
- **Altman blog.** “He had talked to some of the people who kept coming back, and they loved it” slightly upgrades passage 170. Altman says “then you would talk to those 5% of users, and some of them like really loved it.” Keep “some” attached to “loved.” Luna’s full-transcript blog makes a different mistake with the same passage. “The internal version had worse models and different interfaces” fills in more than “We had better models, we had other interfaces” actually says. [Transcript](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/data/en-altman-68m.txt:172)
- **Mooroo newsletter.** “مورو نے ہمارے ساتھ رات کی ایک واک کا یہ قصہ سنایا” leaves the scene looking like an ordinary walk. Gul says “کوئی knowledge نہیں ہے مجھے LSD کی اتنی” in 409, describes taking it in 410, then says “walk کے لیے چلتے ہیں” in 420. Keep that setup in one sentence. The scene and the reaction are otherwise sourced. [Transcript](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/data/ur-k2-131m.txt:411)
- **Altman chapters.** “0:00 Growing up a nerd” points to passage 28, which starts at 3:50 with “how would you explain them who you are in next 60 seconds?” Passage 1 opens “So what version of you has died?” The renderer forces the first timestamp to zero. Give the opening montage its own label when it exists. [Transcript](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/data/en-altman-68m.txt:3)

## 4. Exact prompt edits

Line numbers refer to [prompts-v1.ts](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/prompts-v1.ts). Delete the rejection list. Keep limits where they matter for publication, attribution or verification.

- **WRITER, replace the opening through line 27.** Delete the headings and rejection list in that span.

  > Write publishable copy in the assigned voice. Build it around one story or claim. Open with the detail that makes it worth telling. Use the recording’s own particulars and turns of phrase. Keep who said what, how certain they were, and the context that changes the meaning. Frame allegations and disputed claims as the speaker’s from the first mention, including in headlines. Copy quoted words from one speaker in one passage. Paraphrase everything else. End on the last detail, decision or line of dialogue that pays off the opening.

- **WRITER language, replace 29–30.** Share the same recording-level language, script and spellings across all calls.

  > Use the supplied language and script for all generated fields, including titles and chapter names. Write Hindi in Devanagari and Urdu in Urdu script. Keep the recording’s natural code-switching. Use the supplied spelling for each name throughout. Copy direct quotes in their source script.

- **EXAMPLES, replace 32–43.** Use one positive example that shows how a show can tell a guest story.

  > Style example. At six-thirty in the morning, Tim Gannon was frying onions outside a Tampa radio booth. He’d brought a burner, hot oil and a flashlight. The DJ raved about it. Use the scene and its consequence to tell the story. Take the facts for your piece from its own recording.

- **VOICE and VOICE_FOR, replace the conversation instruction in both, at 93 and 123.**

  > Write as the show. Name the guest when introducing their account. Then follow the scene, question or decision itself. Attribute again when the speaker changes or the claim needs it. Use “we” for what the show did or asked.

- **EDITOR, replace 113–114.** Add the language, script and name-spelling fields needed by the writers.

  > Find four to eight strong stories across the recording. For each, give the passage range with the setup, turning point and ending, plus one sentence on what makes it worth telling. Include any separate passage that changes the meaning. Assign one lead to each writer. Add supporting passages when they help tell that same story. Give writers different leads when the material supports it. Give one language, script and set of name spellings for the recording.

- **Blog, replace 47.** Pass the writer’s assigned source word count to the existing length calculation.

  > Aim for ${blogWords(n)} words. Use the space the assigned story needs.

- **X, replace 52–54.**

  > Write up to eight posts, each at most 270 characters. Open with the strongest specific claim or moment. Give each next post something new to reveal. End with the consequence, answer or line that rewards reading the first post.

- **LinkedIn, replace 57–60.**

  > Write 120 to 220 words for readers in this field. Open in under 140 characters with a decision, mistake or detail that shows the stakes. Show what happened next. Use short plain-text paragraphs and end on the result.

- **Newsletter, replace 63–65.** Keep the subject and preview limits.

  > Tell one scene or argument to a regular reader in 200 to 350 words of plain Markdown paragraphs. Start inside the story. Give enough setup to understand the turn. Close on the payoff. If there is a specific reason to watch the full video, add it in a separate final line.

- **Show notes, replace 67–70.** Use this as a standalone prompt with shared language and spelling guidance.

  > Give the episode a specific title and a two- or three-sentence summary. Name the people and use one detail that helps a listener decide whether to play it. Mark the actual start of each major topic across the recording using its passage number and a short title. Give three to six specific takeaways. Attribute disputed claims wherever they appear. List up to eight distinct references a listener might look up, including none when appropriate.

- **Quote cards, replace 72–74.** Use this as a standalone prompt with shared name spellings.

  > Pick up to eight quotes. Each should make sense on a card to someone who hasn’t seen the video. Prefer a complete thought with a detail, image or turn of phrase. Copy an exact span of at most 200 characters from a single speaker in one passage. Return that passage number and the speaker’s name when certain.

## 5. Structure

Keep the editor plus parallel writers for long recordings. Keep the writer briefs as leads backed by passages. Treat the editor’s summaries as guidance. One film brief implies this shoot had a million-dollar camera budget. Passage 60 says “some videos,” which Terra correctly preserves. On short recordings, test giving writers the whole transcript with a shared voice and distinct leads. The full-transcript comparison is promising for speed, but the Keke voice slip shows what happens when each writer classifies the recording on its own.

The saved Terra runs estimate $0.012–$0.026 per set and 13–31 seconds. The six named examples have editor calls of 6–19 seconds. Luna full recorded 4–11 seconds on five clips. The edited Luna and Terra runs often got different story assignments, so these samples don’t isolate writer quality. Compare the two on the same saved briefs and measure from a cold run before choosing a default. I would skip a routine polish call. It adds a serial step where short prompts and better story selection should do the work.

Keep show notes and quote extraction parallel. Validate each card against its cited passage and confirmed speaker. Drop a card if it fails verification or needs missing context. Validate chapter IDs and order before rendering timestamps. Cap and dedupe “Mentioned” in code. Regenerate only the requested format on rewrite, using its saved source passages and the same voice and language. Retrieve more source if the note changes the angle.

## 6. Top five changes

1. Keep attribution and qualifying context with the claim from the first line.
2. Give each writer one lead with a setup, a turn and an ending. Let those details carry the show’s point of view.
3. Verify quote text and speaker against the cited passage. Accept fewer cards.
4. Share one language, script and name-spelling choice across the set.
5. Give X one new beat per post and end on the payoff to its opening.
