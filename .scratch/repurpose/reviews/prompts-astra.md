# Repurpose prompt review

## 1. Verdict

I’d publish individual pieces. I wouldn’t publish a whole set unchecked. I read all ten Terra sets. Palmer’s blog goes from the baseline’s “Success can change your circumstances” to “My son slapped me in the face one last time, then fell asleep in my arms.” I’d keep that change. The biggest risk is putting someone else’s words in the creator’s mouth.

**Best — Altman on LinkedIn.** “Sam Altman misses spending a Saturday afternoon in a coffee shop, mostly scrolling the internet.” By the end, “there would be two security guys sitting at the next table.” The second detail changes what the first one means. He can still buy coffee. He misses being anonymous. The show has a point of view just by choosing those two details.

**Worst — the filming newsletter.** “I missed my partner, but Majd is awesome, and we went into the shoot together.” The email assumes the narrator was the contestant who lost a partner. Then the email jumps from an ankle injury to Nolan’s mom, a storm and 1,500 drones. I’d cut it back to the test run and the last-minute replacement.

## 2. What gives the machine away

- **It recaps the interview.** “Raj had asked Altman…” Then “Altman said he believes in pluralism…” Then “When Raj first asked about his biggest worry…” The newsletter buries Raj’s best question. If Google having AI worried Sam, why would Sam having it be safer?
- **It keeps writing after the story ends.** In the Gemini email, “This time, his colleague agrees.” Two more paragraphs recount the same exchange. The send-off is “The full video also includes a moment with Del after the exchange.” The writer saw only the start of that moment.
- **X openings vary.** The line “Gavin existed.” works because the next sentence names the mystery. “When Sam Altman was starting OpenAI, he says the default response was strong skepticism” delays the interesting part until post four. The drone thread delivers its reveal at midnight, then trails off with “We were down to six.” End on the faces in the sky.
- **The set forgets its own spelling.** “अभिषेक Kar” becomes “Abhishek Kar”. “مورو” becomes “Mooroo”. The Urdu notes start “Triple Trouble Podcast mein”. The other edited run uses “Triple Trouble Podcast میں”. Both runs use Luna for notes. The script varies even with the same model.
- **Lists look like quotas.** Mentioned has 50 entries for Gannon, 54 for Mooroo and 99 for Houser. “The Thin Red Line” appears twice. The eight-card quota gives us “Wish me well.” alongside Palmer’s excellent “I began designing a character to survive my life. That character is Keke Palmer.”

## 3. Accuracy

I checked the outputs against the transcripts. A guest’s historical claims still need attribution even when transcribed correctly.

- **Filming email.** “suddenly I needed a substitute partner.” Passage 84 says “we had to find a substitute last minute” and then “I miss my partner.” One label covers both. Passage 60 also puts “I'm gonna kick it over to my head of camera” and “Hi, I'm Emily” under S1. The crew needed a substitute. Whose partner changed is unclear.
- **Hindi story.** The blog opens “आधी रात को मैं एक गाँव पहुँचा”. In passage 1, Kartik says “एक बड़ी छोटी सी कहानी सुनाता हूँ एक गुरुजी की”. Passage 2 hands the story to the guru. The card “मैं कारीगर नहीं हूँ, मैं तो चोर हूँ।” credits RJ Kartik. Passage 8 introduces the thief’s reply with “तो व्यक्ति हंसने लगा कि”. Both first persons belong inside the tale.
- **Spanish cards.** “Sebastián, eres la persona más arrogante que conozco” is credited to Sebastián. Passage 8 identifies “Iris, mi mamá”. In 10 he says “me la encontré llorando y me dijo” before her words. Likewise “Pon fecha y anúnciala” is Florian’s advice in 28.
- **Altman card.** “You can't launch a product with 5% retention. That's terrible.” Passage 170 introduces this with “many people would look at that and say”. In 171 he calls heavy use by fans “a very good sign.” The card makes the objection look like his verdict.
- **Altman blog.** “Before ChatGPT launched, Altman had already made another bet” adds a date relationship. Passages 105–108 say “After we finished training GPT-4” and “They hadn't even seen GPT-4.” That dates the compute bet against GPT-4’s release. The timing relative to ChatGPT is missing.
- **Gemini takeaway.** “shooting from a moving train” places Henry aboard. Passage 1 places the target in “Car number six”. In 14–15 Henry asks “Where'd I hit him?” and hears “Neck. On a moving train.” Say the target was on the train.
- **Ashoka cards.** “उन्होंने ही कहा था। Information.” passes at 90. It joins S1 in 92 with S2 in 93. The “48 घंटे” card at 117 joins “50 पैसे की चीज रातों-रात...” in 113 to another speaker’s “पाँच की वापस।” in 114. “सम्राट अशोका जी के नौ secret agents थे।” is in 159 and credited to 160. All three timestamps point to real passages and miss the words.

## 4. Prompt edits

Line numbers refer to [prompts-v1.ts](/Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/prompts-v1.ts). Replace the ranges below. Keep the other lines. Delete 21–27 entirely. The blanket ban on commentary costs us the host’s best question. Keep strict limits where a mistake changes who said what.

**WRITER, 5–11**

> Write for the creator. Use the title to check names. Use the passages for events. Treat the editor’s notes as leads. Preserve who did what, when, and how sure they were. Attribute disputed claims in the sentence that introduces them.
>
> A speaker label can contain several voices. Follow the words. When ownership is unclear, describe only what is certain. Quote a continuous stretch from one passage exactly.

**WRITER, 14–19**

> Follow one question or incident. Open with the detail that makes it worth telling. Keep the speaker’s distinctive phrasing. Show what changed, what complicates the answer or what happened next. End on the detail that settles it or leaves it open. Write headings in sentence case.

**Language, 30**

> Use the supplied script and name spellings in every generated field. Keep natural code-switching. Preserve the original text inside direct quotes.

**EXAMPLES, 32–43**

> Example of a show’s voice. Use only the technique.
>
> Source — The host asks the owner about moving the last seating up fifteen minutes. She says the last bus home left at 11 and her kitchen crew used to finish at 11:15.
>
> Copy — We asked the owner why she moved the last seating up by fifteen minutes. Her kitchen crew used to finish at 11:15. The last bus home left at 11.

**VOICE, 92–93 and VOICE_FOR, 122–123**  
Use the same text in both places. Keep the existing kind selectors.

> Solo — Write as the creator. Use “I” for their own experience. Introduce stories they tell about others in the third person. Keep dialogue with the person who spoke it.
>
> Conversation — Write as the show. Name the guest early. Take a position by choosing which question to press or which two facts to put together. Use “we” for things the show actually did. Once the speaker is clear, tell the story directly. Renew attribution when the speaker changes or a claim needs it.

For Altman, I’d use passages 213–219. “Raj asked Sam Altman why starting another AI company would make AI safer. Sam’s answer rules out a world where OpenAI alone has it, too.” That’s an editorial choice the exchange supports. We don’t need to invent the host’s reaction.

**EDITOR, 112–114**

> people — List the creator, hosts and guests. Use names only when certain. Mark mixed labels as uncertain.
>
> stories — Pick up to six distinct moments across the recording. Give the first and last passage of each stretch. Keep it to 25 passages or fewer. Include the setup and check the next exchange for a correction or payoff. In what, name the actor, the turn and any caveat. Identify stories told in character.
>
> assign — Give each writer one lead by list position, starting at 1. Vary leads when possible. Add a second range only if it changes the answer to the same question.

**FORMAT**

- **Blog, 47.** “Use up to ${blogWords(n)} words. Keep each section tied to the question in the title.” Pass the excerpt word count. Cut the compute and staffing detours from the launch story.
- **X, 52–54.** “Write two to six posts of up to 270 characters each. Lead with the surprising answer and enough context to understand it. Each post adds evidence or changes the reader’s understanding. Save a consequence, exception or reversal for the end.”
- **LinkedIn, 57–58. Delete 60.** “Use up to 220 words. Open in under 140 characters on a decision, a cost or an incident peers would recognize. Follow it to the detail that changes how they see it.”
- **Newsletter, 63–64.** “Tell one reader one complete story in up to 350 words. Give them something the subject and preview left out. Close on the story’s strongest remaining detail. Add a viewing invitation only when you can name a specific extra scene.”
- **Notes, 70.** “Mentioned — Pick up to six distinct names from the spoken passages that help listeners follow up on a chapter. Prefer works, tools or people discussed in depth. Return an empty list when none qualify.”
- **Cards, 72–74.** “Choose up to eight lines that make sense alone and represent the speaker’s own meaning. Read the sentences around each one. Skip borrowed dialogue, hypothetical objections and lines that need a missing referent. Copy fewer than 200 characters exactly from one passage. Give its number and the speaker’s name when certain. Return fewer or none as needed.”

## 5. Structure and cost

Keep the editor and parallel writers. Full Luna led all four Altman pieces with 5% retention. Its Palmer blog went back to third person. Edited Luna found a lovely K2 opening, “Mooroo نے K2 دیکھا تو رو پڑے۔” Terra’s editor stopped the K2 range at 115. Even with one extra passage it missed the tears in 117. Compare both writers on identical passages before paying more for Terra. The assignments differ here.

The ten Terra sets recorded $0.0118–$0.0257 each and 12.6–31.0 seconds. All fit the $0.05 target. The editor alone took 20.8 seconds on Houser. Skip a final polish call. Trim the speaker inventory and send notes and cards only the source rules, language and their own format. Keep them running alongside the editor.

Set script and title-backed names before those calls. Use Devanagari for Hindi and Urdu script for Urdu. Supply “Abhishek Kar” and “Mooroo” consistently. Save that context and the passages for single-format rewrites.

The harness checks card words against the whole transcript and tolerates dropped words. Of 80 Terra-set cards, two failed even that check. Three more passed but failed against their cited passage. Validate exact spans locally, enforce length and drop failures. Check chapter order and bounds before assigning times. Code can catch a bad passage. The model still has to catch a borrowed opinion.

## 6. Top five, ranked

1. Protect the creator’s “I” and keep quoted opinions with their owners.
2. Check every card against its own passage. Let weak cards drop.
3. Give each writer one question and its real ending. Altman’s X range ends at 159. In 161 he questions his own test. That’s the ending.
4. Replace recap instructions with the show’s question and the guest’s most revealing detail. Remove minimum lengths.
5. Set script and names once. Cap and deduplicate Mentioned.
