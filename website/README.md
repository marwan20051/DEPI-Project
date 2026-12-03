# MedFlow pharmacy website

The public practice storefront is published at [MedFlow on GitHub Pages](https://marwan20051.github.io/DEPI-Project/). It uses a Bright Care product snapshot and keeps practice sales, stock changes, and return requests in the current browser. The customer chat calls Tasneem's public n8n webhook. The Dashboard link opens Lojain's dashboard.

The Node edition supports shared SQLite demo orders, live Supabase inventory, and server-side n8n workflows. Use Node.js 24. From this directory, copy `.env.example` to `.env`, configure the relevant Supabase and webhook settings, set a persistent random `RETURN_RECEIPT_KEY`, and run `node --env-file=.env server.mjs`. Open `http://127.0.0.1:3102/demo` for the shared demo or `http://127.0.0.1:3102/` for the live storefront.

To refresh the Pages site with the configured local server running, run `node build-pages.mjs ../docs` here. Publish the resulting `docs` directory from the main branch.
