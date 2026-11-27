# Getting recommended by AI assistants (Astra research, 2026-11-27)

Nobody can buy or guarantee a recommendation. Narriflow controls publication, access, accuracy, submission and measurement. Reviewers control their coverage; each assistant controls what it retrieves and recommends.

## What the evidence says

- In 91,493 ChatGPT buying answers, 59% cited a "best X" list. When the list was independent, ChatGPT named its first-place pick 72% of the time; for a vendor's own list, 53% (Outrank, 2026-11-23, https://www.outrank.so/case-studies/listicles-ai-citations).
- In 750 ChatGPT prompts, "best X" lists were 43.8% of source links; for software, a first-party list appeared for 34% of prompts and a first-party landing page for 37.2% (Ahrefs, 2025-12-04, https://ahrefs.com/blog/best-lists-research/).
- Once a buyer asks about a specific product, product pages lead (24.1% of citations), then comparisons (13.3%) and listicles (13.2%) (Ten Speed, 2026-09-03, https://www.tenspeed.io/blog/what-ai-cites-b2b-evaluation-stage).
- Brand mentions on YouTube and across the web correlate with AI visibility far more than a site's page count does (0.74 and 0.66 to 0.71 against 0.19; Ahrefs, 2025-12-12, https://ahrefs.com/blog/ai-brand-visibility-correlations/). Correlation, established brands only.
- 85% of cited pages appeared in only one of four engines, so tracking one assistant misses most of the picture (Outrank, same study).
- `llms.txt`: Google says it ignores it; 97% of 38,000 such files got zero requests in a month (Ahrefs, 2026-06-15, https://ahrefs.com/blog/llmstxt-study/). Not worth building for the blog.
- On-page tactics (FAQ blocks, question headings, tables, author boxes) show no reliable lift once pages on the same site are compared. A paragraph that directly answers the question, explicit prices and a truthful recent date do (Chen and Koudas, 2026-10, https://arxiv.org/html/2610.15033v1; controlled experiment, 2026-05-25, https://arxiv.org/abs/2605.25517).

## Where each assistant looks

| Assistant | Source | Owner action |
|---|---|---|
| ChatGPT | Own `OAI-SearchBot` plus outside providers, Microsoft among them | Keep public pages crawlable; submit to Bing Webmaster Tools |
| Claude | `Claude-SearchBot`; search providers have included Brave | No console; keep pages crawlable (Brave follows Googlebot access) |
| Gemini, AI Overviews, AI Mode | Google's index (`Googlebot`) | Verify in Search Console, submit the sitemap, leave the Search generative AI control on. Blocking `Google-Extended` would limit Gemini-app grounding |
| Grok | Live web plus public X posts; no documented crawler name | Public HTML; real X posts with results |
| Perplexity | Own index (`PerplexityBot`) | Keep pages crawlable |
| Copilot | Bing (`bingbot`) | Bing Webmaster Tools, sitemap, IndexNow |

## On the site (built in this effort)

1. Public pages are plain server-rendered HTML with the product name, what it does, prices and limits as text.
2. One source of current product facts (pricing page, docs) that comparisons link back to.
3. `Organization`, `WebSite`, `SoftwareApplication` with offers, `BlogPosting`, `BreadcrumbList`.
4. A sitemap with truthful `lastmod`, and an RSS feed.

## Off the site (owner, in order of expected effect)

1. **Independent hands-on comparisons** on pages already visible for the buyer's question. Offer reviewers a source episode, test access and the method; let them reach their own conclusion. First shortlist from the live results on 2026-11-27: iTechGuides (appeared for both "OpusClip alternatives" and "Vizard alternatives"), HandlyTech, Render Report, Rankite.
2. **G2 and Capterra profiles** in the right category, with reviews from real users. Both already have an alternatives page for Vizard.
3. **YouTube creators** showing a side-by-side: clip boundaries, caption corrections, a dubbed export.
4. **Communities** where the workflow is discussed (podcasting subreddits, X): answer the specific question, disclose affiliation, show the result.
5. **Product Hunt, LinkedIn, directories** for launch reach and identity. No evidence they move recommendations on their own.

Also: verify the domain in Google Search Console and Bing Webmaster Tools and submit `/sitemap.xml` once the site is on its real domain.

## The post that matters most

Run one licensed podcast episode through Narriflow, OpusClip and Vizard under stated conditions and publish the clips, errors, correction time, price and where each tool wins. It needs the owner's footage and paid competitor accounts, so it is not in the seed posts.

## Measuring

A spreadsheet is enough to start. Twelve prompts, weekly, two fresh runs per assistant: unbranded discovery ("best AI tool to turn a podcast into shorts"), named alternatives ("OpusClip alternatives for a two-person podcast team"), use-case constraints. Record date, assistant, prompt, products recommended, whether Narriflow was recommended, and every source URL. Track three rates separately: recommended, own domain cited, third-party page that mentions Narriflow cited.

Referrals to watch in analytics: `chatgpt.com` (it also sends `utm_source=chatgpt.com`), `claude.ai`, `gemini.google.com`, `grok.com`, `perplexity.ai`, `copilot.microsoft.com`. Google Search Console has a Search generative AI report; Bing Webmaster Tools has an AI Performance report.

## Who is named today

Top ten web results on 2026-11-27. "Best AI video clipping tools 2026": OpusClip 10/10, Vizard 10/10, Klap 9/10, quso.ai 8/10, Submagic 7/10. "OpusClip alternatives": Vizard 9/10, Klap 8/10, Descript 8/10, Submagic 7/10, CapCut 7/10. "Vizard alternatives": OpusClip 8/10, Descript 8/10, Submagic 8/10, Riverside 5/10. Most of those pages are vendor comparison pages.
