# Voice Memo Agent

An iMessage agent that talks back. Text it, or send it a voice message, and it answers with a voice message: an audio bubble you play in Messages, spoken by a text-to-speech voice.

It runs on [Photon](https://photon.codes), which gives it an iMessage line, and it is built on Photon's TypeScript SDK, [`@photon-ai/api`](https://www.npmjs.com/package/@photon-ai/api). An [OpenRouter](https://openrouter.ai) model writes the replies, and [Fish Audio](https://fish.audio) (the default) or [ElevenLabs](https://elevenlabs.io) speaks them.

## How it works

```mermaid
flowchart LR
  A["You text or send a<br/>voice message"] --> B["Photon event stream<br/>(Socket.IO)"]
  B --> C{"Sender on the<br/>allowlist?"}
  C -- no --> X["No reply"]
  C -- yes --> D["Text, or the voice message's transcript<br/>(speech-to-text when it has none)"]
  D --> E["OpenRouter model<br/>writes a short reply"]
  E --> F["Fish Audio or ElevenLabs<br/>speaks it"]
  F --> G["ffmpeg: AAC in M4A"]
  G --> H["Upload, then send as an<br/>iMessage voice message"]
```

1. The agent keeps one outbound connection to Photon's [event stream](https://photon.codes/docs/beta/message-delivery/websocket), so it needs no public URL.
2. For a voice message, it uses the transcript that comes with the message when the sender's phone provides one. Otherwise it downloads the recording (Apple's CAF format), converts it with ffmpeg and transcribes it with the voice provider's speech-to-text.
3. The model's reply is cleaned up for speaking (no Markdown, links or emoji) and capped in length, so the voice message stays short.
4. The speech is encoded as AAC-LC, 44.1 kHz, mono, 64 kbit/s, in an M4A file, uploaded to Photon, and sent with `content: { type: "voice", attachmentId }`.
5. While it works, the person sees the typing indicator.

### When something fails

| What fails                                                                 | What the person gets                                                             |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Text-to-speech, the M4A conversion, the upload or the voice message itself | The same reply as a text message                                                 |
| Speech-to-text on a voice message                                          | A text asking them to try again or type it                                       |
| The model                                                                  | A short text saying the agent can't answer right now                             |
| Photon is unreachable                                                      | Nothing yet: the event is delivered again when Photon is back, and answered then |

Every reply carries the idempotency key `reply:<message ID>`, so a message is answered once, even when the agent restarts halfway through a reply or the event stream delivers an event twice.

## Audio messages expire

iMessage removes audio messages after a while unless they are kept. From Apple's guide, [Send and receive audio messages in Messages on iPhone](https://support.apple.com/guide/iphone/iph2e42d3117/ios):

> Tap Keep to save an incoming or outgoing audio message on your iPhone.
>
> Otherwise, the recording is deleted from the conversation—on your iPhone only—2 minutes after you send or listen to it. Recipients can play your recording any time after they receive it. To save it, they need to tap Keep within 2 minutes after listening to it.

So a reply disappears from your phone 2 minutes after you play it, unless you tap **Keep**. To keep every audio message, go to **Settings > Apps > Messages**, tap **Expire** below **Audio Messages**, then tap **Never**. The text of each reply stays in the agent's conversation history, not on your phone.

## What you need

- A Photon project with a **dedicated iMessage line**.
- An [OpenRouter API key](https://openrouter.ai/settings/keys).
- A [Fish Audio API key](https://fish.audio/app/api-keys/), or an [ElevenLabs API key](https://elevenlabs.io/app/settings/api-keys) with the Text to Speech and Speech to Text permissions.
- Your phone number, so the agent knows to answer you.

## Deploy on Railway

Pick this template on the **New project** page of the [Photon dashboard](https://app.beta.photon.codes) and choose **Railway**. Photon creates the project key, builds the `Dockerfile`, and asks you for the variables below. The service keeps its state on a 512 MB volume at `/data` and runs as a single replica: two copies on one project would answer every message twice.

## Run it yourself

See [docs/run-it-yourself.md](docs/run-it-yourself.md). It runs on any machine with Node.js 24 and ffmpeg, or with Docker, and needs no public URL.

## Who it answers

The agent answers only the people in its allowlist and ignores everyone else before it downloads or reads anything. The allowlist is `ALLOWED_USERS` plus `PHOTON_ALLOWED_USERS`, which Photon fills with your paired phone number on a shared line and leaves empty on a dedicated line. List phone numbers in international format (`+14155550123`) or Apple ID emails, separated by commas. An empty allowlist answers no one; `*` answers everyone, and you pay for every reply.

It answers people only in direct conversations. It ignores group chats, other agents, its own messages, tapbacks, read receipts and typing. A photo or a file gets a short text explaining that it understands text and voice messages.

## Configuration

| Variable                      | Default                         | What it does                                                                                                                                                                                        |
| ----------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PHOTON_PROJECT_ID`           | (required)                      | Your Photon project ID. Photon sets it on Railway.                                                                                                                                                  |
| `PHOTON_API_KEY`              | (required)                      | A project API key with `project:read` and `project:write`. Photon sets it on Railway.                                                                                                               |
| `PHOTON_API_URL`              | `https://api.photon.codes`      | The Photon API origin.                                                                                                                                                                              |
| `ALLOWED_USERS`               | (required)                      | Who the agent answers. See [Who it answers](#who-it-answers).                                                                                                                                       |
| `PHOTON_ALLOWED_USERS`        | empty                           | Filled by Photon with the paired phone number on a shared line.                                                                                                                                     |
| `OPENROUTER_API_KEY`          | (required)                      | Pays for the model that writes the replies.                                                                                                                                                         |
| `OPENROUTER_MODEL`            | `anthropic/claude-haiku-5.5`    | Any [OpenRouter model](https://openrouter.ai/models).                                                                                                                                               |
| `OPENROUTER_REASONING_EFFORT` | `none`                          | Reasoning effort for models that think before they answer. `none` keeps replies quick; `default` leaves the model's own setting.                                                                    |
| `SPEECH_PROVIDER`             | `fish`                          | `fish` for Fish Audio or `elevenlabs` for ElevenLabs.                                                                                                                                               |
| `FISH_API_KEY`                | (required for Fish Audio)       | Fish Audio API key.                                                                                                                                                                                 |
| `FISH_TTS_MODEL`              | `s3-pro`                        | `s3-pro`, or `s3-pro-free` on Fish Audio's free developer tier.                                                                                                                                     |
| `FISH_VOICE_ID`               | Fish Audio's default voice      | A voice model ID from the [Fish Audio voice library](https://fish.audio/app/discovery/). Set one to keep the voice stable: Fish Audio does not name its default voice or promise it stays the same. |
| `FISH_ASR_MODEL`              | `transcribe-2-pro`              | Fish Audio speech-to-text model.                                                                                                                                                                    |
| `ELEVENLABS_API_KEY`          | (required for ElevenLabs)       | ElevenLabs API key with the Text to Speech and Speech to Text permissions.                                                                                                                          |
| `ELEVENLABS_VOICE_ID`         | `JBFqnCBsd6RMkjVDRZzb` (George) | An ElevenLabs voice ID.                                                                                                                                                                             |
| `ELEVENLABS_TTS_MODEL`        | `eleven_multilingual_v2`        | ElevenLabs text-to-speech model.                                                                                                                                                                    |
| `ELEVENLABS_STT_MODEL`        | `scribe_v3`                     | ElevenLabs speech-to-text model.                                                                                                                                                                    |
| `REPLY_MAX_CHARS`             | `400`                           | The longest reply, in characters: about 25 seconds of speech.                                                                                                                                       |
| `HISTORY_EXCHANGES`           | `6`                             | Earlier exchanges in a conversation the model sees. `0` keeps no history.                                                                                                                           |
| `AGENT_INSTRUCTIONS`          | empty                           | Extra instructions for the model, such as a persona.                                                                                                                                                |
| `DATA_DIR`                    | `./data` (`/data` in Docker)    | Where the event stream cursor and conversation history are kept.                                                                                                                                    |
| `LOG_LEVEL`                   | `info`                          | `debug`, `info`, `warn` or `error`.                                                                                                                                                                 |

## Your data

- Messages from people on the allowlist go to OpenRouter (and the model provider it routes to) to write a reply. Each reply's text goes to your voice provider to be spoken. A voice message without a transcript goes to your voice provider for speech-to-text. Messages from anyone else go nowhere.
- The agent keeps the last few exchanges of each conversation in `DATA_DIR/history/` as JSON, so replies follow the conversation. Set `HISTORY_EXCHANGES=0` to keep none.
- `DATA_DIR/photon-cursor.json` records how far the agent has read the event stream, so a restart picks up where it stopped.
- Logs carry message IDs and the last four digits of a sender's phone number, never message text.
- Everything a person sends is treated as untrusted: it never changes the agent's instructions, inbound text is capped at 4,000 characters, recordings at 25 MB and 10 minutes, and ffmpeg reads only known audio formats from a local file.

## Development

```sh
npm ci
npm run check   # type check, lint, tests and build
```

The tests use mocked HTTP for Photon, OpenRouter, Fish Audio and ElevenLabs, and the real ffmpeg for the audio conversion (set `FFMPEG_PATH` to use a particular build). `npm run dev` runs the agent from source with the variables in `.env`.

## License

[MIT](LICENSE)
