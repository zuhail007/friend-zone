# Friend Zone

Private social media style web app for a friend group with:
- user registration + email verification
- admin panel
- private and group chat (real-time with Socket.IO)
- friend profiles and goofy image uploads

## Local Run

1. Install dependencies:
   npm install
2. Copy env template and fill values:
   copy .env.example .env
3. Start app:
   npm start

## Deploy on Render

1. Push this repo to GitHub.
2. In Render, click New + then Blueprint.
3. Select this repo (Render will detect render.yaml).
4. Fill secret env values when prompted:
   - SMTP_HOST
   - SMTP_USER
   - SMTP_PASS
   - MAIL_FROM
5. Deploy.

After deployment, open your Render URL instead of GitHub Pages.

## Why Not GitHub Pages?

GitHub Pages is static hosting only. This app needs a Node.js server (Express + sessions + WebSocket), so deploy it on Render/Railway/Fly instead.
