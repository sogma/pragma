---
description: "A translator's job: a hotel's spring brochure from English into Latin American Spanish, with the client's style guide, glossary and translation memory, AI toolkits and a query sheet."
---

# Translation

Translate a hotel's spring brochure from English into Latin American Spanish. Draft several passages together with the client's style guide, glossary and translation memory, then review the wording in the brochure paragraph by paragraph.

- [[brochure]]: the job. Each paragraph of the client's English is quoted, with a copy below it to translate over. It's tagged `#translate`, which gives it both toolkits in its Tools tab.
- [[passages.table.html]] holds the brochure's four English passages. Open Tools and click a cell in row 1. In **Choose translation**, review access, select the 100% match and press **Use selection**. Review the draft in the Translation cell. Press **Next row** to try row 2. Its 95% match says “con un masaje” where the new brochure says “in the spa”. Change the draft to “en el spa”. While editing, press Ctrl or Cmd + Enter to move to row 3. The closest match has last winter's price, so choose the spring offer. Mark a passage Approved only after checking it.
- Tick rows to work in batches. **Find matches** lists matches and **Translate selected passages** writes Spanish drafts. Use **Add to memory** only on approved rows.
- [[style-guide]]: the client's languages, voice and typographic conventions.
- [[glossary.table.html]]: the client's terms, a row each, with the translation to use, any to avoid and a note.
- [[memory.table.html]] holds the client's approved translations from earlier spring and winter brochures, one passage per row. The translation buttons read the style guide, glossary and memory beside the brochure or passage Table on each run and ask the model to reuse approved wording where a passage matches.
- [[queries.table.html]]: the query sheet, a Table with a row per question: the passage, the question, the client's answer, its status, the document, when it was asked and where its answer was added. Its **Add answers to the glossary** button adds a glossary row for each answered query you tick.
- [[jobs.class.html]]: the job list, a Class holding every document tagged `#translate`, with its client, languages, status and due date. It links both toolkits, which is what puts their buttons on each document it holds.
- [[AGENTS]]: the rules the assistant follows in this folder, such as never changing the client's English.
- [[tools/]] holds the Flows. When a prompt uses the glossary or memory, a **For Each** loop formats the rows from **Load Table** as text.
  - [[tools/choose-translation.flow.html]] looks up the active passage at a 65% minimum. The **Select Item** Markdown template shows the score in bold, changes to the stored English above a divider and the stored Spanish below it. **Use selection** writes that Spanish to the original passage and marks it Drafted. Skip leaves the passage unchanged.
  - [[tools/find-matches.flow.html]] reads the memory once and looks up each selected passage. [[tools/format-matches.applet.html]] groups the scores, English and Spanish for each passage in the Tools tab.
  - [[tools/match-memory.flow.html]] lets you try one passage directly in the graph. Change the minimum score or result limit and compare the highlighted differences.
  - [[tools/translate-passages.flow.html]] reads the style guide, glossary and memory once. Its **For Each** loop translates each selected passage, and **Update Row** writes the draft into that passage's row.
  - [[tools/add-to-memory.flow.html]] adds each selected passage and its translation to the memory with **Add Row**.
  - [[tools/add-to-glossary.flow.html]] asks the AI for the term each selected query settles, then for its translation, and adds both to the glossary with the client's answer as the note. **Update Row** then marks that query In glossary.
  - [[tools/translate.flow.html]]: **Translate** proposes a translation of the selection, and **Alternatives** five versions to step through, keeping the one you pick.
  - [[tools/review.flow.html]] uses the style guide for **Back-translate**, which shows what your Spanish says word for word. **Check terms** flags departures from the style guide and glossary. Both answer under the button and leave the document unchanged. **Query client** drafts a question from the selected passage alone and adds it to the query sheet.

## Try it

**Alternatives** uses Generate Options, which can't use a connected agent. If the model menu marks your default text model **ACP**, select one marked **API** or **Local** on that node in [[tools/translate.flow.html]].

To keep a Table's buttons beside its rows, choose `⋮` › **Tools** in the Table's toolbar. Hover over an icon to see its label. Clicking it opens the Tools tab with the run's progress and results.

To try translation memory without a model, open [[passages.table.html]], tick the third and fourth rows and click **Find matches** in the Tools tab. Allow access to the selected rows and the memory. The rates match at **88%** and the slogan at **79%**. Check the season, price and dinner time before reusing the Spanish. Each passage shows up to three matches scoring at least 70%. Neither Table changes.

To draft and review a translation, clear those ticks first.

1. Open [[passages.table.html]], tick the first two rows, and click **Translate selected passages** in the Tools tab. When asked, allow the Flow to read the Table and this folder and use AI, then to write to the Table. The first draft fills in its row; click **Continue with 1 more** for the second.
2. Right-click a row and choose **Open card** to read its whole draft under the English, and edit it there if you like. Check how the second draft handles “the Garden Room” against [[glossary.table.html]], and compare its words about bags with last winter's in [[memory.table.html]]. Then set its Status to Approved.
3. Open [[brochure]] and ask the assistant in the Right Sidebar: *Put the approved passages' Spanish into the brochure.* In **Suggesting**, its changes wait for you. Compare **Original**, **Changes** and **Edited** above the text, then accept or reject each change. The assistant reads each row's Status, so it leaves drafts out.
4. Back in [[passages.table.html]], tick only the approved row and click **Add to memory**, allowing it to write to the memory. The passage joins the end of [[memory.table.html]], for later jobs to reuse. The button can't tell an approved row from a draft, so it adds whatever you tick.
5. To work on a single passage in the brochure, select its unquoted text and click **Translate**. For the slogan, try **Alternatives** and step through the five versions to keep one: the memory holds last winter's slogan for them to follow.
6. Select a paragraph you've translated and click **Back-translate** or **Check terms**.
7. Select the copy of the rates line and click **Query client**: is $120 per room or per person? The question goes into `queries.table.html` beside the document, after the first click asks to write there. Note the client's answer in its row when it comes, and set its status to Answered.
8. Open [[queries.table.html]], tick the answered query about the terrace, and click **Add answers to the glossary**. Tick only answered queries: the button can't tell an open one from an answered one, and would add a row from an empty answer. Allow it to read this folder, write to the glossary and query sheet, and use AI when asked. A row for *terrace* joins the end of [[glossary.table.html]], with the client's answer as its note, and the query moves to In glossary, as the one about the restaurant's name did.
9. In the Properties tab of [[brochure]], click Status to pick from the job's statuses. This folder's `_properties.json` lists them, and makes Due a date.
10. Open [[jobs.class.html]] to see the job, and change its status there.

To change what the AI is told, open a toolkit in [[tools/]]: each button's prompt is written in a Text node, and so is the line each glossary or memory row becomes. To try a change, right-click the toolkit in the file tree and choose **Open to the side** with the brochure open. Select some text in the brochure, then click **Run** on the button's card. **Try on** in the Flow's toolbar names the document it uses.

## Use it for another client

Give the client's documents their own folder inside this one, where Status stays a choice of the job's statuses and Due a date: outside this folder, both are plain text. Copy [[style-guide]], [[glossary.table.html]], [[memory.table.html]] and [[queries.table.html]] into it, keeping those filenames and the Tables' columns. Edit the guide for that client and language pair, put the client's own terms and approved translations in the glossary and memory, and remove the sample query rows. Tag the documents `#translate`: the same buttons use the guide, glossary, memory and query sheet beside each document. On first use, allow each toolkit to read that client's folder. The rules in [[AGENTS]] apply there too. Keep this example's Class and toolkits while other documents use them.

**Translate** and **Alternatives** send the full translation memory to the model with each request. **Translate selected passages** sends it once per passage. Keep a separate memory for each client and include only passages worth reusing.

To keep the query sheet's **Add answers to the glossary** button, also copy [[tools/add-to-glossary.flow.html]] into a `tools/` folder beside it. For batch translation, copy [[passages.table.html]] into the client's folder. Copy [[tools/find-matches.flow.html]], [[tools/format-matches.applet.html]], [[tools/translate-passages.flow.html]] and [[tools/add-to-memory.flow.html]] into that client's `tools/` folder. Replace the sample passages with the new client's English, leaving their drafts empty.

Client text is often confidential: a local model such as Ollama or LM Studio, added in Settings → AI Models, keeps it on your computer.

Delete this folder once you don't need the example or its toolkits anymore. If a client's folder sits in it, delete only the sample files around it.
