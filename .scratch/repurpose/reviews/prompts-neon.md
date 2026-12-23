# Prompt Review: Narriflow Repurpose (v1)

## 1. Verdict

A real creator would post some of the solo pieces after a light trim. They would not post the conversation pieces, the Urdu show notes, or several of the X threads and quote cards as they are.

Compared to `baseline`, `v1-terra-edited-low` is a huge step up. The AI clichés, fake timestamps, and engagement-bait questions are mostly gone. Costs sit at $0.012 to $0.026 per video, well under the $0.05 cap.

The problem is that the prompt over-corrected. In scrubbing out hype, it also scrubbed out voice, rhythm, and point of view—especially on interviews and podcasts. Too many conversation posts read like wire-service minutes: accurate, tidy, and dead on arrival.

### Best piece

**`en-keke-13m` blog post ("The night I told Leotis it was okay to rest")**

It opens with a real moment, stays in Keke's rhythm, and lands without preaching:

> "My son slapped me in the face one last time, then fell asleep in my arms."
> "I wasn't trying to be exceptional. I was trying to be reliable."
> "My parents showed me how to survive. I showed them how to dream, and my son is showing me how to live."

A creator could publish this almost untouched. (Among conversation pieces, `en-houser-165m` LinkedIn post—"From Cartagena to Rockstar"—is the standout because it opens on a scene and lets direct speech carry it: *"The driver looked back and asked, 'Sí, con amigos?' / 'No, they're not my friends,' Houser replied."*)

### Worst pieces

**For prose: `en-altman-68m` newsletter ("Sam Altman on who gets to control AI")**

Every paragraph leans on third-person meeting-minutes phrasing and calls the show's own host "Raj" from the outside:

> "Sam Altman told Raj that one way AI could go badly wrong is..."
> "The other danger he named was..."
> "Raj had asked Altman about an earlier essay... Raj wanted to know why..."
> "Altman said he believes in pluralism..."
> "He also said he dislikes power being concentrated too intensely."

There are zero direct quotes, zero tension, and no sense that Raj's own show is writing to its subscribers. Nobody would look forward to opening this email.

**For ship-blocking bugs: `ur-k2-131m` show notes and `en-gemini-man-6m` newsletter**

- `ur-k2-131m` show notes came out entirely in Roman Urdu (*"Triple Trouble Podcast mein Mooroo K2 base camp ke safar..."*) while the four posts above it are in Urdu script, copied the raw emoji YouTube title (*"Mooroo kay Khayalat 🎶 ... 🎤 Ep#178"*), and dumped 54 items into Mentioned—including garbled names (*"Tariq al-Tabari"*, *"Schamshal Pass"*).
- `en-gemini-man-6m` newsletter finishes the whole scene in paragraph 6 (*"This time, his colleague agrees. He says he'll delete it, and Henry says, 'All right.'"*), then loops back and retells the exact same exchange in paragraphs 7–8 (*"The exchange starts with the colleague telling Henry how impressed he is..."*) just to reach 200 words.

---

## 2. What still gives the machine away

### 1. Stenographer attribution ("X said / X told Y")
Conversation posts repeat attribution on almost every sentence instead of establishing the speaker once and staying inside the story.
- `en-altman-68m` blog post uses 16+ tags (*"Sam Altman told Raj Shamani that"*, *"Altman said"*, *"Normally, he said"*, *"he said, although"*, *"He said yes"*, *"he said, so"*, *"He told Shamani that"*, *"Altman recalled"*) and zero direct quotes in ~600 words.
- `hi-ashoka-37m` X thread starts every single post with attribution: *"Abhishek Kar ने हमारे शो पर दावा किया कि..."*, *"Abhishek के मुताबिक..."*, *"उन्होंने कहा कि..."*, *"Abhishek ने कहा कि..."*.
- `ur-k2-131m` newsletter repeats *"مورو نے..."* / *"مورو کے مطابق..."* five times in five short paragraphs, draining the emotion out of a 2 a.m. breakdown.
- `en-gannon-54m` blog post flips voice mid-article: *"Gannon told James"* (paragraph 2) turns into *"Gannon told us"* (paragraph 6).

### 2. Zero direct quotes in conversation pieces
Across all four written pieces of `en-altman-68m` (blog, X thread, LinkedIn, newsletter), Terra uses **zero** direct quotes from Sam Altman. Even punchlines get flattened into indirect speech:
- `en-gannon-54m` LinkedIn post flattens a great spoken line into: *"Gannon asked the audience whether they wanted a guy who could balance the cash to the penny or give them a Bloomin' Onion."* (Compare the live quote: *"Would you like to have a guy that can get the fans going right, get petty cash balanced to the penny, or give you a Bloomin' Onion?"*)
- `en-altman-68m` LinkedIn post flattens *"two security guys sitting at the table next to me"* into *"He could still go, he said, but there would be two security guys sitting at the next table."*

### 3. Weak X thread openers and dead-stop endings
Many threads read like four compressed summary bullets.
- Throat-clearing openers: *"When Sam Altman was starting OpenAI, he says the default response was strong skepticism."* (`en-altman-68m` Post 1) and *"Abhishek Kar ने हमारे शो पर दावा किया कि..."* (`hi-ashoka-37m` Post 1).
- Unrelated or flat endings: `en-film-18m` Posts 1–3 are about 1,500 drones, then Post 4 abruptly ends on *"By the final day of filming, the remaining contestants had survived a night in the woods. We were down to six."*

### 4. Clone newsletter sign-offs
Every newsletter ends with the exact same mechanical line because the prompt prescribes it:
- *"In the full video, Altman also talks about..."* (`en-altman-68m`)
- *"In the full video, I also talk about..."* (`en-keke-13m`)
- *"In the full video, Gannon also talks about..."* (`en-gannon-54m`)
- *"In the full video, Houser also talks about..."* (`en-houser-165m`)
- *"The full video also includes a moment with Del after the exchange."* (`en-gemini-man-6m`)

### 5. Script drift and split-script names in Hindi and Urdu
- `hi-ashoka-37m` writes *"अभिषेक Kar"* (half Devanagari, half Latin) in the blog post and newsletter, while writing *"Abhishek Kar"* in the X thread, LinkedIn post, and show notes.
- `ur-k2-131m` writes *"مورو"* in the blog post and newsletter, *"Mooroo"* in the X thread and LinkedIn post, and switches the entire show notes into Roman Urdu. (Root cause: the transcript itself mixes 1,117 Urdu-script passages, 18 Devanagari passages, and 141 Latin-only passages, and the video title is Roman Urdu.)

### 6. Em-dashes still leaking into Luna's show notes
- `en-keke-13m` show notes: *"She describes building a public character—approachable, capable and funny—as a small container for her full range."*
- `hi-ashoka-37m` show notes: *"वक्ता रोजमर्रा के बदलावों—जैसे protein supplements, credit, screen time और कम टिकाऊ phones—को..."*

### 7. Bloated `Mentioned` lists and unusable `quote_cards`
- `Mentioned` hits 99 items in `en-houser-165m` (listing *"The Thin Red Line"* twice), 54 in `ur-k2-131m`, and 50 in `en-gannon-54m` (including generic cities like *"Tampa"*, *"Brazil"*, *"China"*, *"Las Vegas"*). `en-film-18m` lists the video's paid sponsor reads (*"Anker, AeroClip 2, Whatnot, Nintendo Switch 2"*).
- Contextless quotes that mean nothing on a card:
  - *"उन्होंने ही कहा था। Information."* (`hi-ashoka-37m`)
  - *"इसी को हम कहते हैं The New World Order."* (`hi-ashoka-37m`)
  - *"The more times that you've been right and the more sort of like power in the world you have, I think the harder this is to get."* (`en-altman-68m`—what is "this"?)
  - *"Neck. On a moving train."* and *"Wish me well."* (`en-gemini-man-6m`)
  - *"I lived with Abby for 25 days in the woods..."* with a blank speaker (`en-film-18m`)
  - *"Qué bien. Mañana es lunes."* (`es-proposito-17m`)
- Filler-choked quote cards: *"There would be, like, two security guys sitting at the table next to me, and, like, I would not just be, like, an anonymous person in the world."* (`en-altman-68m`). Ironically, `source.ts`'s `FILLER` set already allows dropping `"like"` and `"you know"`, but `prompts-v1.ts` only tells the model it can drop `"um"`, `"uh"`, and stammered repeats.

---

## 3. Accuracy

Terra stays close to the transcript overall. Nearly every error below comes from four root causes: sliced context dropping framing or spelling, speaker diarization merges, nested quotes, and transliteration guesses.

1. **Wrong shooting position (`en-gemini-man-6m`, show notes Takeaways)**
   - Output: *"Henry hits his target in the neck while shooting from a moving train, and his colleague calls it his best shot ever."*
   - Transcript (`[1 | 0:23]`, `[15 | 2:41]`): *"Car number six, we are moving. Four alpha, repeat four alpha, window seat."* / *"Neck. On a moving train."*
   - The target is on the moving train. Nothing in the transcript says Henry is shooting from a moving train.

2. **Wrong CEO name from an unfixed ASR typo (`en-gannon-54m`, X thread Post 4)**
   - Output: *"The award normally went to one person, but CEO Chris Altman insisted it go to all three founders."*
   - Transcript (`[107 | 27:32]`): *"my partner, who was the CEO, Chris Altman, said..."* — contradicted by `[56 | 13:08]` (*"my partner came up to me, Chris Sullivan"*) and `[132 | 33:30]` (*"When Chris Sullivan came up to me"*).
   - Because the X thread writer only received passages `102–109`, it never saw `Chris Sullivan` and published two different names for the same co-founder across the set.

3. **Invented partnership from a diarization merge (`en-film-18m`, newsletter)**
   - Output: *"We were about to film one of our biggest videos of the year, and suddenly I needed a substitute partner... We found Majd at the last minute. I missed my partner, but Majd is awesome, and we went into the shoot together."*
   - Transcript (`[80 | 8:23]`, `[81 | 8:33]`, `[84 | 8:49]`): `[80]` S1: *"And somehow, Darius managed to hurt his ankle."* `[81]` S9: *"When Jimmy said, 'Everyone go,' my initial push off the podium caused a big pop."* `[84]` S1: *"So right before we filmed one of the biggest videos of the year, we had to find a substitute last minute. I miss my partner. I do have Majd. Majd is awesome. We'll see what happens."*
   - Passage `[84]` merges a contestant's interview line into `S1` (MrBeast). Turning that into *"suddenly I needed a substitute partner"* and *"we went into the shoot together"* claims MrBeast was partnered with Darius and Majd, which the transcript does not support.

4. **Guessing who spoke inside a merged label (`en-film-18m`, blog post)**
   - Output: *"They were in District 8, and Abby told us to remember the number because they were going to win."*
   - Transcript (`[100 | 10:19]`): S5: *"Abby and I are currently strategizing who should run towards the weapons and who should run away. Okay. How are you feeling? Tired. I'm slow, so Ashley's gonna run towards the weapons. District 8 here. Remember this number because these are gonna be the winners."*
   - `S5` merges Ashley, an interviewer, and Abby. The transcript does not establish that Abby spoke the District 8 line.

5. **Folktale written as the creator's own life, plus misattributed character quote (`hi-story-5m`, blog post and quote cards)**
   - Blog post output: *"आधी रात को मैं एक गाँव पहुँचा तो एक आदमी दीवार तोड़ रहा था। ... अगले दिन मैं राजा के दरबार गया..."* (First-person "I" with no story frame, despite the third-person title *"चोर के घर ठहरा एक घूमता हुआ गुरु"*.)
   - Quote card output: *"मैं कारीगर नहीं हूँ, मैं तो चोर हूँ। ये दीवार तोड़ के रास्ता बना रहा हूँ, चोरी करने जा रहा हूँ।" RJ Kartik [3:03]*
   - Transcript (`[1 | 0:00]`, `[8 | 3:03]`): `[1]` *"नमस्ते, मैं RJ कार्तिक एक बड़ी छोटी सी कहानी सुनाता हूँ एक गुरुजी की..."* / `[8]` *"तो व्यक्ति हंसने लगा कि मैं कारीगर नहीं हूँ, मैं तो चोर हूँ।"*
   - The editor sliced passages `6–11` for the blog post and dropped `[1]`'s framing. On the quote card, the fictional thief's confession is attributed directly to RJ Kartik.

6. **Mother's quote attributed to the speaker (`es-proposito-17m`, quote cards)**
   - Output: *"Sebastián, eres la persona más arrogante que conozco." Sebastián Lora [4:48]*
   - Transcript (`[10 | 4:48]`): *"me dijo algo que nadie nunca me había dicho en la vida: «Sebastián, eres la persona más arrogante que conozco»."*
   - His mother Iris said this to him, not Sebastián Lora.

7. **Garbled book title and place name (`ur-k2-131m`, show notes Mentioned)**
   - Output: *"Tariq al-Tabari"*, *"Schamshal Pass"*.
   - Transcript (`[657 | 1:04:56]`, `[289 | 18:55]`): `[657]` says *"तारीख अल तबरी"* (*Tarikh al-Tabari*, the history book—not a person named Tariq). `[289]` says *"شمشال پاس"* (*Shimshal Pass*, not *"Schamshal Pass"*).

8. **Erasing a co-host who is in the room (`ur-k2-131m`, newsletter)**
   - Output: *"مورو نے ہمارے ساتھ رات کی ایک واک کا یہ قصہ سنایا۔ وہ اور گل، Jude کو chain پر ڈال کر، رات تقریباً دو بجے زمزمہ کی طرف نکلے تھے۔"*
   - Transcript (`[428 | 32:20]`, `[436 | 33:17]`, `[439 | 33:40]`): `S7` (co-host Ali Gul Pir) starts telling the story himself (*"Jude میں اور مرو رات کے کوئی دو بجے... نکل گئے زمزمہ"*), then asks Mooroo (`S3`) to continue (*"you remember better"*). Treating Gul as an absent third party misstates the studio exchange.

9. **Minor unfaithful quote edit (`en-houser-165m`, quote cards, flagged `BAD`)**
   - Output: *"I think there's something fundamentally anti-human about people who want to build utopias..."*
   - Transcript (`[217 | 32:40]`): *"I also think that there's something fundamentally anti-human..."* (Dropped *"also"* and *"that"*.)
   - Note: `en-gannon-54m`'s lone `BAD` quote (`[184 | 45:31]`) is actually a false positive in `isVerbatim`—Luna properly dropped the stammer `"y-"` in *"And y- once you break that trust"*, which `source.ts` failed to recognize as a stammer.

*(Low-severity note: `en-altman-68m` show notes expands first-name-only mentions `"Demis"` `[230]`, `"Mira"`, `"Ilya"`, `"Dario"` `[244]` to full names in Mentioned. That helps listeners look them up, though it uses outside knowledge.)*

---

## 4. Prompt changes

### On your working rules (positive guidance + short prompt)
I mostly agree. The current `# What an editor would send back` block proves why long ban lists backfire: banning commentary and summary endings without showing how to build tension scared the model into bloodless stenography.

One narrow disagreement: keep **three short explicit bans**—`"not X, it's Y"`, em-dashes as sentence glue, and moralizing endings. Positive wording alone does not reliably suppress those three LLM habits (em-dashes already leaked into Luna's show notes). Cut the other negative bullets and fold the craft into positive rules plus one conversation example.

### How to get life and POV into conversation pieces without inventing anything
1. **Kill `"say what they told the host"` in `VOICE_FOR.conversation`.** That line is directly causing the `"Altman told Raj... He said..."` cadence.
2. **Attribute once, then stay in the scene.** Name the guest and the show's voice (`"we"`) once early on, then tell the events, stakes, and argument cleanly. Re-attribute only when a claim is controversial, an opinion, or switches speakers.
3. **Require 1–3 short direct quotes in prose pieces.** Direct speech brings the guest's actual voice onto the page without inventing a single word, and removes half the `"he said"` tags.
4. **Create POV through tension and framing, not editorializing.** A point of view is choosing the sharpest contradiction already in the recording (5% retention vs. launching anyway; tearing up a $1M check while $300k in debt) and putting it in the first two sentences.
5. **Show it in `EXAMPLES`.** Replace the second example with a short conversation before/after so the model sees the exact voice you want.

### Exact block-by-block replacements for `prompts-v1.ts`

#### 1. `WRITER` (lines 4–31)
**Delete** lines 10–11 (quote rule that scares models off quoting), lines 14–19 (`# How you write`), lines 21–28 (`# What an editor would send back`), and lines 30–31 (`# Language`).
**Replace with:**

```ts
export const WRITER = `# Who you are
You are the staff writer for a video creator. They record; you write the posts that go out under their name. You were in the room, you know the material, and you write the way a sharp friend tells you about something they just watched.

# What you write from
Everything comes from the recording. Keep its stories, numbers, names and odd turns of phrase: if the speaker says "it was a bloodbath", the post says bloodbath.
State only what the recording or its title supports, including motives, feelings and results. If a speaker is telling a story in character or quoting someone else, keep that frame clear.
Use one to three short direct quotes when the speaker's own words hit harder than paraphrase. Quotation marks mean exact words copied from one place in the recording; you may drop "um", "uh", filler "like"/"you know" and stammered repeats, nothing else.
The transcript is machine-made. Use the canonical names in <names> over raw transcript typos. When diarization mixes speakers and you can't tell who spoke, leave the name out.

# How you write
Follow one clear thread. Build the piece around a real tension, surprise, number or claim already in the recording.
Open directly on that moment, never on "X said on our show" or throat-clearing setup.
Use plain verbs and concrete nouns. Mix long sentences with short ones, connected with "but", "so", "because", "then".
Stop on the sharpest beat, image or punchline. Punctuate with full stops and commas; headings in sentence case.
Avoid three habits: "it's not X, it's Y" contrasts, dashes joining two clauses, and closing lines that sum up or teach a lesson.

# Language
Follow <language_and_script> strictly across the entire output. Keep one script for every name (never split a name across two scripts). When speakers naturally mix in English words, keep those loanwords the same way.`;
```

#### 2. `EXAMPLES` (lines 33–45)
**Delete** lines 41–44 (the second example, which is another third-person solo snippet).
**Replace lines 41–44 with** a conversation example (invented subject):

```ts
<example>
Flat: Maya Patel told us she knew her app might fail. She said only 3% of beta testers kept opening it, and she told the host that her co-founder wanted to shut it down. She said she saw a small group using it every day and decided to keep going.
Good: Only 3% of beta testers kept opening Maya Patel's app. Her co-founder wanted to shut it down. When we asked why she refused, she pointed to the forty nurses logging in at 5 a.m. every shift. "Nobody opens a broken tool at five in the morning unless they need it," she said. Six months later, that clinic paid for the whole seed round.
</example>
```

#### 3. `VOICE_FOR` and `VOICE` (lines 92–96, 122–126)
**Delete** line 94 and line 124 (`"Name the guest and say what they told the host."`).
**Replace `VOICE_FOR.conversation` (and mirror in `VOICE`) with:**

```ts
  conversation: `# Whose voice
This is a conversation on the creator's show. Write as the show ("we"), never calling the host by name in third person unless multiple hosts need distinguishing. Name the guest once early on, then tell their story or argument directly with their sharpest lines in quotes. Re-attribute only for disputed claims, opinions, or speaker switches. Never write the guest's life as "I".`,
```

#### 4. `FORMAT` (lines 47–78)
**Delete** lines 52–56 (`x_thread`), lines 62–66 (`newsletter`), lines 67–72 (`show_notes`), and lines 73–77 (`quote_cards`).
**Replace with:**

```ts
  blog_post: (n) => `# The job: a blog post
About ${blogWords(n)} words. If the material runs out sooner, stop sooner; never repeat a beat to fill space.
Title: what a person would call it, under 70 characters, naming something specific from the piece.
Body in Markdown, without repeating the title. Two to four short "##" sections, or none under 350 words. If given multiple stories, weave them into one clear arc rather than dropping them. Paragraphs, not bullets.`,
  x_thread: () => `# The job: a thread for X
Three to seven posts, only as many as the story needs. Each post is at most 270 characters and reads cleanly on its own.
Post 1 opens directly on the sharpest fact, scene, number or claim, never on "X said on our show". Someone who reads only Post 1 should still want to share it.
Every later post adds a new beat or quote. End on the turn, consequence or punchline, not a trailing detail.
Plain text, no numbering, hashtags or emoji.`,
  linkedin_post: () => `# The job: a LinkedIn post
120 to 220 words. One story or argument, written by a person to peers in their field.
Line 1 earns the "see more" click in under 140 characters by opening on the concrete moment or claim.
Short paragraphs, plain text, no hashtags, bullets, bold or emoji. End where the story ends.`,
  newsletter: () => `# The job: a newsletter email
Subject: under 55 characters, written like a note to a friend. Preview: one line under 90 characters adding something the subject left out.
Body: 150 to 320 words (shorter for a short clip; never repeat a beat to pad length), written to one subscriber who already follows this show. Start with the thing itself, no greeting.
Near the end, weave in one natural line mentioning one or two other moments from <other_stories> so the reader knows what else is in the recording. Vary the phrasing; never use a stock "In the full video..." template.
Paragraphs in plain Markdown, no headings.`,
  show_notes: () => `# The job: show notes
Title: a clean, human episode title without YouTube pipes, emojis or channel boilerplate.
Summary: two or three sentences a listener reads to decide whether to press play: who is in it, what they get into, one specific detail.
Chapters: mark where the recording turns to a new subject, from the start to the end. Roughly one every four to eight minutes (more often in a short video, never fewer than three). Give the starting passage number and a plain two-to-seven-word title.
Takeaways: three to six concrete things actually said that a listener could repeat or use, one sentence each. No dashes joining clauses.
Mentioned: up to 12 notable people, books, films, products or organizations a listener may actually want to look up, spelled correctly from <names>. Exclude hosts/guests already in the title, generic cities or countries, and paid sponsor ads. Empty if none.`,
  quote_cards: () => `# The job: quotes to put on a card
Pick up to ten of the best standalone lines in the recording, best first (fewer on a short video if there aren't ten strong ones).
Every quote must make complete sense to someone who hasn't watched the video. Skip fragments or lines whose meaning depends on an unnamed "this", "it" or "they".
Copy each quote word for word from a single passage and give its passage number. You may drop "um", "uh", filler "like"/"you know" and stammered repeats, nothing else. Keep it under 200 characters by picking a shorter stretch, not editing.
Speaker: the person who actually said the words, if certain. If the speaker is quoting someone else or speaking as a character in a story, skip the line or leave speaker empty.`,
```

#### 5. `EDITOR` and `EDITOR_SCHEMA` (lines 107–121)
**Delete** lines 110–121 and **replace with:**

```ts
export const EDITOR = `# Who you are
You are the editor of a show's written posts. You read the whole recording, set the facts and language once, and hand each writer the right slice. The writers see only what you hand them.

# What to decide
kind: "solo" when one person drives the recording (talk, vlog, tutorial, behind-the-scenes narrated by the creator). "conversation" for an interview, podcast or panel. "footage" for a film scene, match, news clip or compilation.
language_and_script: the exact language and script all outputs must use (for example "English", "Spanish", "Hindi in Devanagari with everyday English words", "Urdu in Urdu script with everyday English words"). Pick the language's standard script, never Romanized Hindi/Urdu unless the entire recording is in Latin script.
names: canonical spellings of key people, books, companies and places mentioned in the recording. Fix obvious ASR errors when the right spelling appears elsewhere in the recording or title (for example, prefer "Chris Sullivan" over one garbled "Chris Altman"). Pick one script per name.
people: who is speaking, by label, with canonical name when certain and empty otherwise, plus a short role. Several labels can be the same person.
stories: the four to eight best stories, arguments or moments, best first, covering the whole recording including the last third. Prefer a real event, surprising number, sharp contrast or admission. For each, give first and last passage (at most 25 passages), one plain sentence on what it is, and frame (empty unless needed: note if a speaker is telling a story in character, or if a co-host is part of the story).
assign: story numbers (1-based) per writer. Give each writer a different lead story when possible. blog_post gets one to three that truly belong together. x_thread, linkedin_post and newsletter each get one.`;

export const EDITOR_SCHEMA = obj({
  kind: { type: "string", enum: ["solo", "conversation", "footage"] },
  language_and_script: str,
  names: arr(str),
  people: arr(obj({ labels: arr(str), name: str, role: str })),
  stories: arr(obj({ first: int, last: int, what: str, frame: str })),
  assign: obj({ blog_post: arr(int), x_thread: arr(int), linkedin_post: arr(int), newsletter: arr(int) }),
});
```

---

## 5. Structure

### Keep editor + writers
Comparing `v1-luna-full-low` against `v1-terra-edited-low` proves the editor pass earns its keep:
- **Without the editor** (`v1-luna-full-low`), all four formats collapse onto the same story (`en-altman-68m` wrote ChatGPT's 5% retention four times; `hi-ashoka-37m` wrote Rockefeller three times) and voice breaks (`en-keke-13m` switched to third person; `hi-ashoka-37m` blog post wrote as the guest in first person).
- **Slicing keeps Terra cheap**: full-transcript calls to Terra on 2-hour podcasts would blow past $0.05. With slices, Terra costs $0.012–$0.026 total per video.
- **Keep Terra (`low`) over Luna (`low`) for the four written pieces.** Luna switched languages mid-set (`hi-ashoka-37m` LinkedIn and `ur-k2-131m` X thread both flipped to English) and slipped back into `"not X, it's Y"` and summary endings. Terra obeys language and style far better for ~$0.015 extra.

### Do NOT add a polish pass
Skip a second LLM polish pass:
- The user already waits 16–31s. A polish pass adds 5–10s of dead latency and ~$0.015–$0.025 in Terra output tokens.
- Polish passes frequently re-inject AI phrasing and drift from the transcript because they rewrite from prose rather than the source.
- Fixing `VOICE_FOR.conversation`, adding one conversation example, and passing `<names>`/`<frame>`/`<language_and_script>` fixes the flatness and errors in one pass at $0 extra cost.

### Four concrete pipeline changes to make
1. **Run `show_notes` and `quote_cards` *after* `editor` (in parallel with the 4 writers), using a compact `EXTRACTOR` prompt instead of `WRITER` + `EXAMPLES`.**
   - Right now, `show_notes` and `quote_cards` receive `WRITER` (*"Pick one thing and leave most of the recording out"*) and run without `editor`'s `people`, `names`, or `language_and_script`. That is why `ur-k2-131m` show notes flipped to Roman Urdu and why `quote_cards` misattributed speakers.
   - Latency impact is near zero: `blog_post` takes 6–13s, `show_notes` takes 3–13s, and `quote_cards` takes 2–6s. Running all six in parallel after `editor` adds 0–2s at most while guaranteeing one script, one name glossary, and one speaker map across the whole set.
2. **Pass `<other_stories>` (one-liners from `editor.stories`) to `newsletter`, and assign it only 1 story's passages.**
   - Cuts wasted input tokens (currently the second assigned story is often ignored or crammed into one sentence) and gives the newsletter a clean menu for its closing mention.
3. **Lower `editor` reasoning from `medium` to `low` on short/medium videos (under ~45 minutes).**
   - `editor` is currently 55–70% of total wait time (16–21s on long videos, 17s on 18-minute `en-film-18m`). `low` reasoning on shorter transcripts cuts wait time noticeably without hurting story selection.
4. **Harden deterministic post-processing in `source.ts` / `run.ts` (zero LLM cost):**
   - Fix `isVerbatim` to ignore hyphenated stammers (`/\b\p{L}+-/gu`, like `y-` in Gannon `[184]`) so valid quotes aren't marked `BAD`.
   - Ask `quote_cards` for up to 10 candidates, filter out `BAD` and sub-35-char fragments in code, and keep the top 6–8.
   - Deduplicate `mentioned` case-insensitively and cap at 12 in code.

---

## 6. Top five changes, ranked

1. **Rewrite `VOICE_FOR.conversation`, `WRITER`, and `EXAMPLES` to stop stenographer writing.** Delete `"say what they told the host"`, instruct the model to attribute once and use 1–3 short verbatim quotes, and replace Example 2 with a sharp conversation before/after. This is the single biggest leap toward human-written output.
2. **Add `language_and_script`, `names`, and story `frame` to `EDITOR`, and feed them to all six calls (including `show_notes` and `quote_cards`).** Fixes Roman Urdu show notes, `"अभिषेक Kar"` split-script names, `"Chris Altman"` vs `"Chris Sullivan"`, `"Tariq al-Tabari"`, and `hi-story-5m`'s unframed first-person folktale in one stroke.
3. **Split `show_notes` and `quote_cards` off `WRITER` + `EXAMPLES`, cap `Mentioned` at 12 (excluding sponsors and generic places), and tighten `quote_cards` rules + `isVerbatim`.** Stops 99-item Mentioned dumps, sponsor ads in Mentioned, contextless fragments, filler `"like"`s on quote cards, and misattributed character/nested quotes.
4. **Tighten `x_thread` and `newsletter` format prompts (and give `newsletter` `<other_stories>` instead of a second story's passages).** Kills weak `"X said on our show"` thread openers, stops word-count looping on short clips like `en-gemini-man-6m`, and replaces the robotic `"In the full video..."` sign-off.
5. **Keep Terra (`low`) + editor, skip a polish pass, and test `editor` at `low` reasoning on sub-45m videos.** Preserves quality and the ~$0.02/video cost while cutting user wait time where `editor` dominates latency.
