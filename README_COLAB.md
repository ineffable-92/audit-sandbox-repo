# Qatar Perishable Supply-Shock & Margin-Protection Engine (v3.1 Core)

Upload `qatar-perishables-engine-v3.1.zip` to Google Colab (Files panel on the left) and run this single cell:

```bash
%%bash
unzip -qo qatar-perishables-engine-v3.1.zip -d app
cd app
npm install --silent
npm run typecheck
npm test
```

Expected output:
- `tsc --noEmit` exits with 0 errors.
- `vitest run` reports **7 passed (7)** across Gates 1–7, with the 15-SKU x 500-path Compound Hormuz + Ramadan simulation executing in under 100ms.
