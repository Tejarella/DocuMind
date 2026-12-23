# DocuMind

Reads a company's invoices, contracts and policies on its own computer. It pulls out invoice fields, flags risky contract
clauses and odd invoices, and answers questions with the page the answer came from. No document leaves the machine.

New to all this? Read [LEARN.md](LEARN.md): it explains every part in plain words, in the order to study them.

## Run it (Windows)

You need [Python 3.10+](https://www.python.org/downloads/), [Node.js 22+](https://nodejs.org) and [Ollama](https://ollama.com). Docker is not needed.

Open a terminal in this folder:

1. `python manage.py setup`, **once**. It downloads about 3 GB, creates practice accounts and **prints their password: write it down**.
2. `python manage.py start`. Your browser opens http://127.0.0.1:8000. Keep the terminal open; Ctrl+C stops the app.
   Lost the password? `python manage.py reset-password` sets a new one.
3. Sign in as `priya` and upload files from the `samples` folder.

| Username | Who | Try this |
|---|---|---|
| `priya` | Finance manager | everything: upload, ask, review, hold a payment |
| `rahul` | Finance member | upload and ask, but no original page images or invoice alerts |
| `arjun` | HR manager | can't see Finance's documents, even through questions |
| `meera` | System admin | manages people and settings, can't open documents |

## Change the web page

`Frontend/src` holds the React + TypeScript code. While DocuMind is running, `npm run dev` in `Frontend` shows your changes at once.
`python manage.py start` rebuilds the page by itself when its code has changed.

To run the two parts in separate terminals: `python manage.py start --no-browser` for the backend on port 8000, and
`npm run preview` in `Frontend` for the page on http://127.0.0.1:4173.

## If it is slow

The language model needs about 3 GB of free memory. On this laptop an invoice takes 30 to 60 seconds and an answer 5 to 40.
When Chrome or other big programs fill the memory it becomes several times slower, so close them first.

## Run history

Results are also saved as readable JSON files in the `run history` folder. The database (SQLite) stays the original.

- `documents`: one file per upload, written when processing ends and updated after a review. Deleting a document deletes its file.
- `rag sessions`: one file per question session, named by its UUID. A new session starts after 30 minutes without a question.

Personal data is masked in these files, but they aren't encrypted and anyone who can open the folder can read them.

## Check it

```
.venv\Scripts\python -m pytest Backend/tests -q      rem tests, under a minute or so
python manage.py evaluate                            rem scores the real models; close the app first
```

## What is simpler than the original design

| Design | Here | Why, and when to change |
|---|---|---|
| Docker Compose | `manage.py` | Docker isn't installed. Add it when you deploy to a server. |
| PostgreSQL | SQLite file | Nothing to install. Set `DATABASE_URL` to move; existing data needs copying. |
| Redis + Celery | one background thread | One laptop, one model: a second worker would only wait. |
| Qdrant server | Qdrant inside the app | Same code. Pass a server address when you have many documents. |
| llama3.1 8B | llama3.2 3B | Fits this laptop. Set `LLM_MODEL` on a machine with an 8 GB GPU. |
| Phoenix | own `tracing.py` + History page | Shows the same idea with nothing extra running. |
| Fine-tuned clause model (CUAD) | written rules | Works with no training data. Good first machine-learning project later. |
| Isolation Forest | compare with vendor's median | Needs far more invoices per vendor to be useful. |
| LLM writes SQL | LLM fills a form, code writes the SQL | The 3B model made confident mistakes. Revisit with a bigger model. |
| LangGraph agent | clause-by-clause comparison | Exact and instant for the one multi-step task in the design. |
| RAGAS, MLflow, CI | `Backend/eval/run.py` | Add when you start comparing models. |

**Not built:** virus scanning (ClamAV), email inbox watching, automatic backups, retraining from corrections (they are
saved in the `feedback` table, ready for it).

## Before using it for real documents

- The encryption keys sit in `Backend/data` beside the files they protect. That guards a copied file, not a stolen laptop: turn on BitLocker.
- It listens only on this computer. To share it on a network, put HTTPS in front first.
- Back up the whole `Backend/data` folder. Without its `.key` files the documents can't be opened.
- Contract flags come from simple rules and can miss things. They don't replace a lawyer.
