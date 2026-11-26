# Dealer Performance Dashboard (website)

Web version of `Dealer_Performance_Dashboard_East1_East2_East3.xlsx`: Regional view, Dealer view and Geo map, styled like the workbook.

**This repository holds code only. It contains no dealer data.** All data and logins live in a private folder in the admin's Google Drive, through the Apps Script back-end.

| Part | Where | What |
|---|---|---|
| `index.html`, `app.js`, `style.css` | GitHub Pages | The website |
| `engine.js` | GitHub Pages + Apps Script | Rebuilds every dashboard figure from the raw sheets, using the workbook's formulas |
| `config.js` | GitHub Pages | Back-end address (`apiUrl`), title, default region, link to the OneDrive master file |
| `apps-script/Code.gs` | Google Apps Script | Private back-end: logins, data storage, and handing each login only its own data |

## Who sees what
- **Admin**: everything, plus the Admin page (upload data, manage logins).
- **Region login**: Regional view, Geo map and every dealer of one region.
- **Dealer group login**: Dealer view for its own dealer codes only. The server sends that login nothing else; the region benchmark arrives as region totals and ranks only.

## Updating the data
1. Update the master Excel in OneDrive as usual.
2. In Excel Online: **File → Save as → Download a copy**.
3. Website → **Admin** → drop the file → **Publish to website**. Every login sees the new figures straight away.

## One-time back-end install
1. Open <https://script.new> while signed in to the Google account that should own the data.
2. Delete the sample code, then paste in all of `apps-script/Code.gs`. Press **Ctrl+S** to save.
3. **Deploy → New deployment → ⚙ Web app**: *Execute as* **Me**, *Who has access* **Anyone** → **Deploy** → **Authorize access** → **Allow**.
4. Copy the **Web app URL** (ends with `/exec`) into `config.js` as `apiUrl`.
5. Open the website. The first visit asks you to create the admin login.

## Updating the back-end code
Apps Script → **Deploy → Manage deployments → ✏ Edit → Version: New version → Deploy**. The URL stays the same.
