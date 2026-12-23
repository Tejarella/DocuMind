"""Creates made-up practice documents in the samples/ folder, plus the right answers for them.

    python scripts/make_samples.py
All companies, people and numbers are invented.
"""
import io
import json
import sys
from pathlib import Path

import cv2
import docx
import pymupdf
import numpy as np

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "samples"


def gstin(first14: str) -> str:
    """Add the correct check character."""
    chars, total = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", 0
    for i, c in enumerate(first14):
        v = chars.index(c) * (2 if i % 2 else 1)
        total += v // 36 + v % 36
    return first14 + chars[(36 - total % 36) % 36]


SHARMA = ("Sharma Office Supplies Pvt Ltd", "14 Lamington Road, Mumbai 400007", gstin("27AABCS1234F1Z"), "50100234567812")
KAVERI = ("Kaveri Logistics", "Peenya Industrial Area, Bengaluru 560058", gstin("29AAGCK7781M1Z"), "33120045678901")
PIONEER = ("Pioneer Infotech", "Hinjewadi Phase 2, Pune 411057", gstin("27AAHCP5521Q1Z"), "91802233445566")
DECCAN = ("Deccan Print House", "Somajiguda, Hyderabad 500082", "36AAFCD9021K1Z0", "60011223344556")      # wrong check digit
SURYA = ("सूर्या ट्रेडर्स", "करोल बाग, नई दिल्ली 110005", gstin("07AAKFS4410Q1Z"), "20456789012345")

# file, vendor, number, date, items, photo?
INVOICES = [
    ("sharma_july.pdf", SHARMA, "SOS-2026-0711", "09-07-2026", [("A4 paper, box of 5 reams", 30, 285), ("Stapler", 10, 220)], False),
    ("sharma_august.pdf", SHARMA, "SOS-2026-0835", "18-08-2026", [("Toner cartridge 85A", 6, 3450)], False),
    ("sharma_december_photo.jpg", SHARMA, "SOS-2026-1182", "04-12-2026", [("A4 paper, box of 5 reams", 20, 285), ("Toner cartridge 85A", 4, 3450)], True),
    ("kaveri_0431.pdf", KAVERI, "KL/26/0431", "29-10-2026", [("Freight, Mumbai to Bengaluru", 1, 36000), ("Loading charges", 1, 6000)], False),
    ("kaveri_0457_photo.jpg", KAVERI, "KL/26/0457", "12-11-2026", [("Freight, Mumbai to Bengaluru", 1, 36000), ("Loading charges", 1, 6000)], True),
    ("pioneer_october.pdf", PIONEER, "PI-88102", "14-10-2026", [("Laptop service, annual", 12, 1500)], False),
    ("pioneer_november_new_bank.pdf", (*PIONEER[:3], "77009988776655"), "PI-88213", "28-11-2026", [("Network switch, 24 port", 2, 9800)], False),
    ("deccan_photo.jpg", DECCAN, "INV-2291", "03-12-2026", [("Brochure printing, 500 copies", 500, 15)], True),
    ("surya_hindi_photo.jpg", SURYA, "ST-0098", "21-11-2026", [("Office chair", 4, 4200)], True),
]


def make_pdf(html_pages: list[str]) -> bytes:
    pdf = pymupdf.open()
    for html in html_pages:
        page = pdf.new_page(width=595, height=842)
        page.insert_htmlbox(pymupdf.Rect(50, 50, 545, 800), html, css="* {font-family: sans-serif; font-size: 11px; line-height: 1.5}")
    return pdf.tobytes(garbage=3, deflate=True)


def invoice_html(vendor, no, day, items):
    sub = sum(q * r for _, q, r in items)
    tax = round(sub * 0.18, 2)
    rows = "".join(f"<tr><td>{d}</td><td style='text-align:right'>{q}</td><td style='text-align:right'>{r:,.2f}</td>"
                   f"<td style='text-align:right'>{q * r:,.2f}</td></tr>" for d, q, r in items)
    html = f"""<p style="font-size:18px"><b>{vendor[0]}</b></p><p>{vendor[1]}</p><p>GSTIN: {vendor[2]}</p><p>&nbsp;</p>
    <p><b>TAX INVOICE</b></p><p>Invoice No: {no}</p><p>Date: {day}</p>
    <p>Bill to: Asterion Retail Ltd, Andheri East, Mumbai</p><p>&nbsp;</p>
    <table style="width:100%"><tr><th style="text-align:left">Description</th><th style="text-align:right">Qty</th>
    <th style="text-align:right">Rate</th><th style="text-align:right">Amount</th></tr>{rows}
    <tr><td>Subtotal</td><td></td><td></td><td style="text-align:right">{sub:,.2f}</td></tr>
    <tr><td>IGST 18%</td><td></td><td></td><td style="text-align:right">{tax:,.2f}</td></tr>
    <tr><td><b>Total</b></td><td></td><td></td><td style="text-align:right"><b>{sub + tax:,.2f}</b></td></tr></table>
    <p>&nbsp;</p><p>Pay to A/C No: {vendor[3]}</p><p>Phone: 98201 44556</p>"""
    return html, round(sub + tax, 2)


def as_photo(pdf: bytes, seed: int) -> bytes:
    """Make a clean page look like a phone photo: tilted, shadowed, a bit noisy."""
    rng = np.random.default_rng(seed)
    pix = pymupdf.open(stream=pdf, filetype="pdf")[0].get_pixmap(dpi=170, alpha=False)
    img = cv2.cvtColor(np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3), cv2.COLOR_RGB2BGR)
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), float(rng.uniform(1.5, 3.5)) * rng.choice([-1, 1]), 1)
    img = cv2.warpAffine(img, m, (w, h), borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    shadow = np.linspace(1.0, 0.55, w)[None, :, None] * np.linspace(1.0, 0.85, h)[:, None, None]
    img = img * shadow + rng.normal(0, 5, img.shape)
    return cv2.imencode(".jpg", np.clip(img, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()


def contract(version):
    v2 = version == 2
    clauses = [
        ("1.1", "Services. Vendor shall provide cloud hosting and support services to Client as described in Schedule A."),
        ("2.1", "Term. This Agreement starts on 1 October 2026 and continues for one year." if v2 else "Term. This Agreement starts on 15 January 2025 and continues for one year."),
        ("4.2", "Service levels. Vendor shall keep the service available 99.5% of each calendar month."),
        ("7.2", f"Payment terms. Client shall pay all undisputed invoices within {'forty-five (45)' if v2 else 'thirty (30)'} days of receipt. Late payments attract interest at 1.5% per month."),
        ("8.3", "Fees. Vendor may increase the Fees by up to ten percent (10%) once in any twelve-month period on thirty (30) days' notice."),
        None,
        ("9.4", "Liability. Client shall be liable for all losses arising from any data breach caused by Client's users, without limitation."),
        ("9.5", "Vendor's aggregate liability under this Agreement shall not exceed the Fees paid in the preceding twelve (12) months."),
        ("12.1", "Renewal. This Agreement shall automatically renew for successive one-year terms unless either party gives ninety (90) days' written notice of non-renewal.") if v2 else
        ("12.1", "Renewal. The parties may renew this Agreement only by signing a written extension."),
        ("13.2", "Termination. Vendor may terminate this Agreement for convenience on sixty (60) days' written notice."),
        ("14.1", "Governing law. This Agreement shall be governed by the laws of India, and the courts at Bengaluru shall have exclusive jurisdiction."),
    ]
    pages = [f"<p style='font-size:17px'><b>Master Services Agreement, version {version}</b></p><p>Between Nimbus Cloud Services Pvt Ltd (Vendor) and Asterion Retail Ltd (Client).</p>"]
    for c in clauses:
        if c is None:
            pages.append("")
        else:
            pages[-1] += f"<p>{c[0]} {c[1]}</p>"
    return make_pdf(pages)


def leave_policy():
    d = docx.Document()
    d.add_heading("Leave Policy 2026", 0)
    for t in ["This policy applies to all permanent employees of Asterion Retail Ltd.",
              "Earned leave. Permanent employees are entitled to eighteen (18) days of earned leave per calendar year, accrued monthly.",
              "Sick leave. Employees may take up to ten (10) days of sick leave a year. A medical certificate is needed after two days in a row.",
              "Carry forward. Up to thirty (30) days of unused earned leave may be carried into the next year.",
              "Maternity leave. Eligible employees are entitled to twenty-six (26) weeks of paid maternity leave."]:
        d.add_paragraph(t)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


EXPENSES = ["<p style='font-size:17px'><b>Travel and Expense Policy</b></p><p>This policy applies to all employees.</p>"
            "<p>Hotel stays are reimbursed up to Rs 5,000 per night in metro cities and Rs 3,500 per night elsewhere.</p>"
            "<p>Meals are reimbursed up to Rs 1,200 per day. Alcohol is not reimbursed.</p>"
            "<p>Employees must submit expense claims within 15 days of returning. Claims need original receipts.</p>"
            "<p>Economy class must be used for all domestic flights.</p>"]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    truth = {}
    for n, (file, vendor, no, day, items, photo) in enumerate(INVOICES):
        html, total = invoice_html(vendor, no, day, items)
        data = make_pdf([html])
        (OUT / file).write_bytes(as_photo(data, n) if photo else data)
        d, m, y = day.split("-")
        truth[file] = {"vendor": vendor[0], "gstin": vendor[2], "invoice_no": no, "invoice_date": f"{y}-{m}-{d}", "total": total}
    (OUT / "Nimbus_MSA_v1.pdf").write_bytes(contract(1))
    (OUT / "Nimbus_MSA_v2.pdf").write_bytes(contract(2))
    (OUT / "Travel_and_Expense_Policy.pdf").write_bytes(make_pdf(EXPENSES))
    (OUT / "HR_Leave_Policy_2026.docx").write_bytes(leave_policy())
    (OUT / "answers.json").write_text(json.dumps(truth, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"  {len(truth) + 4} practice documents are in {OUT}")


if __name__ == "__main__":
    main()
