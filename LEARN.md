# Learn DocuMind step by step

Each step names one or two files, what to understand, and something to try. Don't rush: one step a day is plenty.
Files are in `Backend/app` unless a path is given.

## The big picture

```
file -> read text -> hide personal data -> what kind is it?
                                             |- invoice  -> extract fields -> check the maths -> unsure? ask a person
                                             |- contract -> split into clauses -> flag risky ones
        -> cut into passages -> store in the search index

question -> is it an attack? -> what is it about?
                                  |- money -> fill in a form -> code adds it up -> a number, a chart or a list
                                  |- text  -> find passages -> write answer -> check every sentence -> show with source
                                  |- a file -> show it, list its risks, or compare two of them
```

## Words you'll meet

| Word | Meaning |
|---|---|
| **Backend / frontend** | The program doing the work / the page in your browser |
| **API** | The list of URLs the frontend uses to ask the backend for things |
| **LLM** | A model that writes text by predicting the next word. It can sound right and be wrong, so we check it |
| **OCR** | Turning a picture of text into real text |
| **Embedding** | A list of numbers for a text's meaning. Similar meanings get similar numbers |
| **RAG** | Find the right passages first, then let the LLM answer only from them |
| **Guardrail** | A check before or after the AI |
| **Widget** | A part of an answer you can use, such as a chart with its own buttons |

---

## Step 1. Run it and play
Follow the README. Upload `sharma_july.pdf`, then the two `kaveri` files, then both `Nimbus` contracts. Watch the steps appear.
Open **Ask** and try the cards, then your own questions. Look in **History** to see what happened inside.

## Step 2. How the web server works: `main.py`
Every `@app.get(...)` or `@app.post(...)` connects a URL to a Python function. FastAPI checks the input and turns the
returned value into JSON.
**Try:** open http://127.0.0.1:8000/docs, find `/api/health` and press *Try it out*. (That page's design loads from the internet.)

## Step 3. The database: `db.py`
Each class is a table and each attribute is a column. SQLAlchemy writes the SQL for you.
**Try:** install the *SQLite Viewer* extension in VS Code and open `Backend/data/documind.db`.

## Step 4. Signing in: `auth.py`
There is one account. Its password is stored as a bcrypt hash, which can't be turned back. After you sign in, the browser gets a
signed token (JWT) in a cookie that code on the page can't read. `current_user()` checks it before anything else happens.
**Try:** sign in with two browsers and change the password in one. The other is signed out. `_version()` shows why.

## Step 5. Reading files: `reading.py`
Digital PDFs already contain text, so we just read it. Photos are straightened, shadows are removed, then OCR reads them.
Each piece of text keeps its position, which is how To review can show you the exact spot on the page.
**Try:** photograph any printed bill with your phone and upload it.

## Step 6. Hiding personal data: `pii.py`
Regular expressions describe patterns, such as a PAN: 5 letters, 4 digits, 1 letter. Matches become `<PAN>` *before* storing.
**Try:** add a pattern for passport numbers (one letter, seven digits) and a test for it.

## Step 7. Using the LLM safely: `llm.py`, `extraction.py`
This is the most important idea in the project: **let the AI read, and let plain code check.**
The LLM must fill a fixed form (a JSON schema). Then rules test the sums and the GSTIN's check digit. Confidence comes from
evidence: was the text clear, did the rules pass, is the value really on the page? If an amount isn't, `fill_gaps()` takes the
printed one from the same line.
**Try:** upload `deccan_photo.jpg`. Its GSTIN is deliberately wrong. See how it lands in To review.

## Step 8. Contracts and odd invoices: `contracts.py`, `anomalies.py`
Plain rules you can read and argue with.
**Try:** add a rule to `RULES` that flags the word "confidential".

## Step 9. The pipeline: `pipeline.py`
Runs steps 5 to 8 in order on a background thread, so the web page never freezes. Failures are retried.

## Step 10. Search: `search.py`
Keyword search finds exact codes such as `KL/26/0457`. Vector search finds meaning: "when do we pay" matches "within 45 days
of receipt". We merge both lists, then a reranker reads the best 20 closely and keeps the top few.
**Try:** open a question in History and look at the scores under *Pick the best passages*.

## Step 11. Answering: `ask.py`
Follow `answer()` at the bottom from top to bottom. `route()` decides with fixed rules what the question is about, and
`HANDLERS` names the function for each case. Three of them are worth a closer look:
- **documents** (`rag.py`): RAG. The LLM writes, and `Checked` lets a sentence through only if one source has all its numbers and
  means nearly the same. The code adds the citation, so the LLM can't invent one.
  If files differ only by version (`MSA v1`, `MSA v2`), only the newest is used unless you name the old one (`lookup.py`).
- **data** (`spending.py`): rules fill in a form saying what is being asked. Only if they meet a word they don't know does the LLM
  help. Code then writes the SQL and runs it on a temporary copy of your invoices. The first version let the LLM write the SQL
  itself, and it once chose the "largest" invoice by invoice *number*. Small models need small jobs.
- **compare**: matches clauses of two contracts, with no LLM at all.

**Try:** ask "Show spend by vendor" and click *Answered at once* above the answer. You see each step, and the query that was run.

## Step 12. Showing it as it happens: `chats.py`
The backend sends one line of JSON for each thing that happens: a step starts, a sentence passes its check, the answer is done.
That is why you see the work instead of a spinner. If you press Stop, the page closes the connection and the backend stops too.
**Try:** press F12 in the browser, open *Network*, ask something and click on `ask` to see the lines.

## Step 13. The web page: `Frontend/src`
Built with React and TypeScript. `App.tsx` decides which address shows which file of `pages/`. `api.ts` lists every call to the
backend. `ask/` is the Ask page, and `widgets/` holds what an answer can contain: the backend sends only a name and some data, such
as `chart` and its numbers, and `widgets/index.tsx` picks the component that draws it.
React shows document text as plain text, so it can never run as code.
**Try:** run `npm run dev` in `Frontend` in place of `python manage.py page`, change `--accent` at the top of `styles/base.css` and
watch the page update.

## Step 14. Is it any good? `Backend/tests`, `Backend/eval/run.py`
**Tests** check that the code does what we meant. **Evaluation** checks how often the AI is right. You need both.
**Try:** add a question to `QUESTIONS` in `eval/run.py`, run `python manage.py evaluate` and look at Settings > Accuracy.

---

## What to build next, easiest first

1. More PII patterns and contract rules (steps 6 and 8).
2. Add 20 real invoices of your own to the evaluation. This teaches you the most.
3. A widget of your own, such as a calendar of contract end dates (steps 11 and 13).
4. Send traces to **Arize Phoenix** and compare it with our History page.
5. Move to **PostgreSQL** and **Docker Compose**.
6. Train a clause classifier on the public **CUAD** dataset and see if it beats the rules.
7. Fine-tune extraction with **LoRA** on the corrections in the `feedback` table (needs a better GPU, or a free Colab one).

Your design file `DocuMind-how-it-works.html` has the theory behind each of these.
