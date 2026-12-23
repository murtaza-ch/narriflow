# Prompt review: Narriflow's Repurpose feature

Narriflow turns a long video into written posts for the creator: blog post, X thread, LinkedIn post, newsletter email, show notes, quote cards. The owner's goal, in their words: "everything should have human taste and feel human written", accurate, and cheap (about $0.05 a set at most, on OpenAI `gpt-6-luna` and `gpt-6.1-terra`).

## Decided by the owner
- Voice is automatic: one person talking = first person as them; a conversation = the show writing about its guest; footage of something else = a close viewer.
- LinkedIn and newsletter are separate formats.
- The user can later rewrite one format with a short note.

## How it works now (v1)
1. Luna (medium reasoning) reads the whole transcript as an "editor": decides the kind, who is speaking, the best stories, and which writer gets which.
2. Code pulls those exact passages. Terra (low reasoning) writes blog, thread, LinkedIn and newsletter from them, one call each.
3. Luna writes show notes and picks quotes from the full transcript. Code turns passage numbers into real times, so times can't be invented, and checks each quote word for word.

Prompts: `prompts-v1.ts` (a call = WRITER + EXAMPLES + the voice block + the FORMAT block as the system message, then the recording).

## Read, all under /Users/murtaza/Documents/dev/narriflow/.scratch/repurpose/
- `prompts-v1.ts`
- `out/v1-terra-edited-low/*.md` is the leading version. Read at least: en-altman-68m, en-keke-13m, en-film-18m, hi-ashoka-37m, ur-k2-131m, en-gannon-54m.
- `out/v1-luna-edited-low/` is the same pipeline with Luna writing. `out/v1-luna-full-low/` is Luna with the whole transcript and no editor (3 to 5 videos). `out/baseline/` is what the product ships today.
- `data/<video>.txt` is each transcript, with passage numbers, times and speakers.

## What I already see (check it, don't just agree)
- Too flat. In avoiding AI habits the conversation pieces became minutes of a meeting: "Altman said... He said... Altman told...". Accurate, but nobody would share them.
- X threads open and end weakly.
- Hindi and Urdu: the same name is spelled in two scripts across formats, and Urdu show notes came out in Roman letters.
- "Mentioned" is far too long on long videos.
- Some quote picks mean nothing on their own.

## What to return
Write your review to the file named in your task, and give the same content as your final answer. Plain, short sentences.
1. **Verdict** on the leading version: would a real creator post these as they are? Name the best and the worst piece and say why, quoting lines.
2. **What still gives the machine away**, with quoted lines from the outputs.
3. **Accuracy**: anything the outputs state that the transcript does not support. Quote both sides and give the passage number.
4. **Prompt changes**: exact replacement text, block by block, for the lines you'd change. Say which lines to delete. Our working rules are to state the wanted behaviour rather than list banned ones, and to keep the prompt short, so argue if you disagree. Say in particular how to get life and a point of view into conversation pieces without inventing anything.
5. **Structure**: is editor + writers right? Anything to cut, merge or add (for example a final polish pass)? Remember cost and that the user is waiting.
6. **Your top five changes, ranked.**

Do not edit any other file, run git, call paid APIs or start other agents.
