# 🐱 MiaoTranslator PWA

Web App (PWA) on-device per l'analisi audio e visiva dei gatti, compatibile con **iPhone (Safari)**, **Android (Chrome)** e desktop.

## Funzionalità
- **🎙️ Audio (YAMNet)**: riconoscimento suoni felini in tempo reale + analisi bioacustica + calibrazione personale.
- **📷 Fotocamera (2 stadi + Embedder)**: `efficientdet_lite2` + `efficientnet_lite2` (filtro anti-coperte) + `mobilenet_v3_small` per il riconoscimento per nome.
- **🐾 Anagrafica gatti**: nome, sesso (♂️/♀️), razza modificabile e apprendimento posture.
- **📸 Storico offline**: salvataggio locale in IndexedDB con note, verdetti ✓/✕ (auto-marcatura errata sulle modifiche) ed esportazione JSON.

## Pubblicazione su GitHub Pages
1. Crea un repository vuoto su GitHub (es. `miao-translator-pwa`).
2. Collega il remote e fai push:
   ```bash
   git remote add origin https://github.com/<tuo-utente>/miao-translator-pwa.git
   git push -u origin main
   ```
3. Su GitHub apri **Settings → Pages → Source: Deploy from a branch (`main` / `/root`)**.
4. Apri l'URL HTTPS su iPhone (Safari → *Condividi → Aggiungi alla schermata Home*) o Android (Chrome → *Installa app*).
