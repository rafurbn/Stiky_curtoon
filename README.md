<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/ca9686cd-c2bf-45b5-add2-f6de150d668d

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
   - Optional: set `GEMINI_TEXT_MODEL=gemini-2.5-flash-lite`
   - The app falls back to the local deterministic script engine when AI credentials are unavailable
3. Run the app:
   `npm run dev`
