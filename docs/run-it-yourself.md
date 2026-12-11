# Run Voice Memo Agent yourself

This guide runs the agent on your own computer or server. It connects out to Photon's event stream, so it needs no public URL, tunnel or open port.

Run **one copy per Photon project**: two copies would both answer every message.

## 1. What you need

- A Photon project with a **dedicated iMessage line**, its project ID (`pho_prj_...`) and a project API key with `project:read` and `project:write`.
- An OpenRouter API key: https://openrouter.ai/settings/keys
- A Fish Audio API key (https://fish.audio/app/api-keys/), or an ElevenLabs API key with the Text to Speech and Speech to Text permissions (https://elevenlabs.io/app/settings/api-keys).
- Either **Docker**, or **Node.js 24 or later** with **ffmpeg** (any recent build with the native `aac` encoder and Opus decoding; `ffmpeg -encoders` lists `aac`).

## 2. Create the environment file

From the repository root:

```sh
cp .env.example .env
```

Fill in `.env`:

- `PHOTON_PROJECT_ID` and `PHOTON_API_KEY`
- `ALLOWED_USERS`: your phone number in international format, such as `+14155550123`, or your Apple ID email. Separate several with commas. The agent ignores everyone else; if Photon gave you a value for `PHOTON_ALLOWED_USERS`, add it too.
- `OPENROUTER_API_KEY`
- `FISH_API_KEY`, or `SPEECH_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY`

Every other setting is optional; `.env.example` lists them with their defaults. `.env` is in `.gitignore`: never commit it.

## 3a. Run with Docker

```sh
docker build --tag voice-memo .
docker run --rm --env-file .env --volume voice-memo-data:/data voice-memo
```

The `voice-memo-data` volume keeps the event stream cursor and the conversation history between runs.

## 3b. Run with Node.js

```sh
npm ci
npm run build
node --env-file=.env dist/main.js
```

State is kept in `./data`. Set `FFMPEG_PATH` if `ffmpeg` is not on your `PATH`.

## 4. Check it

The log shows `event stream subscribed` once the agent is connected. Text the project's iMessage number from a phone on the allowlist: the typing indicator appears, then a voice message arrives. Send it a voice message and it answers that too.

If nothing arrives:

- `ignored a message from a sender outside the allowlist`: add your number to `ALLOWED_USERS` exactly as iMessage shows it, with the country code.
- `Configuration is incomplete`: the message lists each missing or invalid variable.
- `voice reply failed; answering in text`: the voice provider refused the request; the log line says why (for example a key without the needed permission, or no credit).
- `event stream could not connect`: check the project ID, the API key and `PHOTON_API_URL`.

Stop the agent with Ctrl+C. It finishes the reply in progress first, and picks up any messages that arrived while it was stopped when it starts again (Photon keeps recent events for a limited time).
