# DocuMind

Reads a company's invoices, contracts and policies on its own computer. It pulls out invoice fields, flags risky contract
clauses and odd invoices, and answers questions with the page the answer came from. No document leaves the machine.

New to all this? Read [LEARN.md](LEARN.md): it explains every part in plain words, in the order to study them.

## Run it (Windows)

You need [Python 3.10+](https://www.python.org/downloads/), [Node.js 22+](https://nodejs.org) and [Ollama](https://ollama.com). Docker is not needed.

1. Open a terminal in this folder and run `python manage.py setup`. You do this **once**. It downloads about 3 GB.
2. Run `python manage.py start`. This is the backend, on port 8000.
3. Open a second terminal in this folder and run `python manage.py page`. Your browser opens http://127.0.0.1:4173.
4. Sign in as `admin` with the password `test`, and upload files from the `samples` folder.

Keep both terminals open while you use DocuMind. Ctrl+C stops either one.

**The account:** there is one, and it can use everything. You change its password in Settings > Account. If you forget it,
`python manage.py reset-password` puts the first one back. To use another name or first password, write
`ADMIN_USERNAME=...` and `ADMIN_PASSWORD=...` on two lines of a file named `.env` in this folder, run
`python manage.py reset-password`, and start the backend again.

## What you can ask

Answers come only from your documents. If they don't hold the answer, DocuMind says so.

| Ask | What comes back |
|---|---|
| What are the payment terms with Nimbus? | A short answer. Click its number to see the page it came from |
| Show spend by vendor | A chart you can change: by month or product, another period, GST, as a table or spreadsheet |
| Total spend with Kaveri | One number, and the invoices behind it |
| Show SOS-2026-0711 | The invoice: its items, its alerts and a picture of the page |
| What are the risks in Nimbus MSA v2? | The risky clauses, and what to ask for instead |
| Compare Nimbus MSA v1 and v2 | Every changed word, marked |
| What needs my attention? | Doubtful fields and unusual invoices, which you can settle right there |

You can also drop a file into the question box and ask about it.

## Change the web page

`Frontend/src` holds the React + TypeScript code. Run `npm run dev` in `Frontend` in place of step 3: it uses the same address and
shows your changes at once. `python manage.py page` builds the page again by itself when its code has changed.

## If it is slow

The language model needs about 3 GB of free memory. When Chrome or other big programs fill the memory it becomes several times
slower, so close them first. On this laptop:

- A PDF invoice takes about 10 seconds to read, a photo about 30.
- Charts, lists and comparisons appear at once.
- An answer written by the model takes 2 to 15 seconds, or up to 30 when the model has to load first.

## Backup

Settings > Your data makes a full backup in one file. It holds the keys to your documents too, so keep it somewhere safe.
To bring it back, stop the backend and run `python manage.py restore FILE`. What was there before is moved aside, not deleted.

## Run history

Results are also saved as readable JSON files in the `run history` folder. The database (SQLite) stays the original.

- `documents`: one file per upload, written when processing ends and updated after a review.
- `rag sessions`: one file per chat, named by its UUID.

Deleting a document or a chat deletes its file too. Personal data is masked in these files, but they aren't encrypted and anyone
who can open the folder can read them.

## Check it

```
.venv\Scripts\python -m pytest Backend/tests -q      rem tests, about a minute
python manage.py evaluate                            rem scores the real models; close the app first, to free memory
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
| LLM writes SQL | rules or the LLM fill in a form, code writes the SQL | The 3B model made confident mistakes. Revisit with a bigger model. |
| LangGraph agent | fixed rules choose what to do | Instant, and the same question always takes the same route. |
| RAGAS, MLflow, CI | `Backend/eval/run.py` | Add when you start comparing models. |

**Not built:** virus scanning (ClamAV), email inbox watching, automatic backups, retraining from corrections (they are
saved in the `feedback` table, ready for it).

## Before using it for real documents

- **Change the password.** `test` is written in this file, so anyone can know it.
- The encryption keys sit in `Backend/data` beside the files they protect. That guards a copied file, not a stolen laptop: turn on BitLocker.
- It listens only on this computer. To share it on a network, put HTTPS in front first, and remember that everyone who signs in sees everything.
- Make backups. Without the `.key` files in `Backend/data` the documents can't be opened.
- Contract flags come from simple rules and can miss things. They don't replace a lawyer.
