# BarrierZero — Complete Gemini API (Late-2026) REST Wire Reference

## 1. Antigravity Plugin & mcp_config.json (coding-agents.md)
--- Chunk: gemini-api-guides/coding-agents.md#_preamble (Chunk 1 of 9) (Target) ---
> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md

# Coding agent setup & developer resources


Connecting your agent to official Gemini developer resources helps it write accurate code using current models, the `google-genai` SDK, and the [Interactions API](/docs/interactions-overview).

You can connect your coding agent to Gemini documentation, rules, and CLI tools in five ways:

--- Chunk: gemini-api-guides/coding-agents.md#coding-agent-setup-developer-resources/summary-of-agent-resources-idsummary (Chunk 2 of 9) (Context: +1) ---
## Summary of agent resources  {% id="summary" %}

| Resource | What it provides | Availability |
| :--- | :--- | :--- |
| **[Gemini Agent Skills](/docs/coding-agents#available-skills)** | Step-by-step rules, SDK patterns, and helper scripts for specific features (`gemini-api-dev`, `gemini-live-api-dev`, `gemini-omni-flash-api`). | Pre-installed in [AI Studio Build](https://ai.studio/build); install with `skills.sh`, Context7, or Managed Agents. |
| **[Gemini Docs MCP Server](/docs/coding-agents#mcp-setup)** | Live search (`gemini_search_docs`) and full page reads (`gemini_get_doc`) across all documentation. | Supported in Claude Code, Cursor, OpenAI Codex, and VS Code. |
| **[Gemini API Plugin](/docs/coding-agents#gemini-api-plugin)** | Bundled package with official Gemini skills, the Docs MCP server, and API key tools. | Antigravity. |
| **[Machine-Readable Docs](/docs/coding-agents#machine-readable-docs)** | Clean Markdown pages, `llms.txt` indexes, and content negotiation headers. | All documentation pages on `aistudio.google.com/docs`. |
| **[Gemini API CLI](/docs/cli)** | Stateless CLI (`gemini-api`) to generate media, analyze files, and run managed agents from the shell without writing SDK code. | Install on macOS, Linux, or Windows with the install script, Go, or prebuilt binaries. |

--- Chunk: gemini-api-guides/coding-agents.md#coding-agent-setup-developer-resources/install-gemini-agent-skills-idavailable-skills (Chunk 3 of 9) (Context: +2) ---
## Install Gemini agent skills  {% id="available-skills" %}

Agent skills give your coding agent procedural rules, current model names, and SDK code patterns. Instead of adding long instructions to your prompt, your agent loads each skill only when needed. This helps your agent avoid deprecated SDKs and use modern Gemini patterns.

Skills work alongside the Gemini Docs MCP server. If your agent does not have the MCP server installed, the skill falls back to [`llms.txt`](../gemini-api-reference/llms.md). To learn more about how skills work, read the [Gemini API Skills guide](https://aistudio.google.com/learn/gemini-api-skills).

{% callout type="note" %}
  Skills come pre-installed in [Google AI Studio Build](https://ai.studio/build) and are bundled in the [Gemini API plugin](/docs/coding-agents#gemini-api-plugin) for Antigravity.

{% /callout %}

### Install with the CLI (`skills.sh` or Context7)  {% id="install-skills-cli" %}

Install skills using [skills.sh](https://skills.sh) (recommended) or [Context7](https://context7.com):

```bash
# List all available skills in the repository
npx skills add google-gemini/gemini-skills --list

# Install a specific skill globally with skills.sh
npx skills add google-gemini/gemini-skills --skill <skill-name> --global

# Or install with Context7
npx ctx7 skills install /google-gemini/gemini-skills <skill-name>
```

### Available skills  {% id="skills-catalog" %}

#### `gemini-api-dev` {% id="gemini-api-dev" %}

Skill for building applications with the [Interactions API](/docs/interactions-overview) and the official Gemini API SDKs (`google-genai` for Python and `@google/genai` for TypeScript). This skill covers:

- Text generation, multi-turn chat, streaming, structured outputs, and function calling
- Image generation, text-to-speech (TTS), and multimodal inputs
- Server-side conversation state management, background execution, Deep Research, and managed agents

```bash
npx skills add google-gemini/gemini-skills --skill gemini-api-dev --global
```

#### `gemini-live-api-dev` {% id="gemini-live-api-dev" %}

Skill for building real-time audio and video streaming applications with the [Gemini Live API](/docs/live-api). This skill covers:

- WebSocket session management, ephemeral client tokens, and session resumption
- Streaming audio, video, and text with voice activity detection (VAD) and barge-in support
- Background reasoning (extended thinking), non-blocking asynchronous tool calls, transcription, and live speech translation

```bash
npx skills add google-gemini/gemini-skills --skill gemini-live-api-dev --global
```

#### `gemini-omni-flash-api` {% id="gemini-omni-flash-api" %}

Skill for generating and editing video with Gemini Omni Flash using the Interactions API. Includes helper scripts (`upload_file.py`, `generate_video.py`, `prep_video.py`, `inspect_video.py`) and covers:

- Text-to-video generation and prompt crafting
- First-and-last-frame transitions and reference-guided video generation
- Video extensions and media preprocessing workflows

```bash
npx skills add google-gemini/gemini-skills --skill gemini-omni-flash-api --global
```

### Mount skills in Managed Agents  {% id="managed-agents-skills" %}

When you run remote managed agents with the Interactions API, you can mount the `google-gemini/gemini-skills` repository into the agent's workspace. See the [Gemini API Skills guide](https://aistudio.google.com/learn/gemini-api-skills) for details:

```python
from google import genai

client = genai.Client(http_options={"api_version": "v1beta"})

interaction = client.interactions.create(
    agent="antigravity-preview-09-2026",
    input="Build a script that generates a 5-second video of a neon cityscape.",
    environment={
        "type": "remote",
        "sources": [
            {
                "type": "repository",
                "source": "https://github.com/google-gemini/gemini-skills",
                "target": ".agents",
            }
        ],
    },
)
```

## 2. Gemini 3.8 Flash TTS REST Schema (speech-generation.md)
--- Chunk: gemini-api-guides/speech-generation.md#_preamble (Chunk 1 of 22) (Target) ---
> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md

# Text-to-speech generation (TTS)

The Gemini API can transform text input into single-speaker or multi-speaker
audio using Gemini text-to-speech (TTS) generation capabilities.
Text-to-speech generation is
*[controllable](/docs/speech-generation#controllable)*, meaning you can combine
structured turn metadata (`speech_metadata`) and inline vocal tags to guide the
*style*, *accent*, *pace*, and *tone* of the audio.

The TTS capability differs from speech generation provided through the
[Live API](/docs/live-api), which is designed for interactive,
unstructured audio, and multimodal inputs and outputs. While the Live API excels
in dynamic conversational contexts, TTS through the Gemini API
is tailored for scenarios that require exact text recitation with fine-grained
control over style and sound, such as podcast or audiobook generation.

This guide shows you how to generate single-speaker and multi-speaker audio from
text using [Gemini 3.8 Flash TTS](/docs/models/gemini-3.8-flash-tts)
(`gemini-3.8-flash-tts`) and
[Gemini 3.8 Flash-Lite TTS](/docs/models/gemini-3.8-flash-lite-tts)
(`gemini-3.8-flash-lite-tts`).

--- Chunk: gemini-api-guides/speech-generation.md#text-to-speech-generation-tts/before-you-begin-classhide-from-toc-idbefore-you-begin (Chunk 2 of 22) (Context: +1) ---
## Before you begin  {% class="hide-from-toc" id="before-you-begin" %}

Ensure you use a Gemini TTS model listed in the
[Supported models](/docs/speech-generation#supported-models) section, and
upgrade to the latest Google GenAI SDK (`google-genai >= 2.25.0` for Python or
`@google/genai >= 2.24.0` for JavaScript/TypeScript) or use the REST API. For
optimal results, review
[When to use which model](/docs/speech-generation#when-to-use-which-model) to
select the best model for your workload.

You may find it useful to
[test the Gemini TTS models in AI Studio](https://aistudio.google.com/generate-speech)
before you start building.

{% callout type="note" %}
  TTS models accept text-only inputs and produce audio-only outputs. For a
  complete list of restrictions specific to TTS models, review the
  [Limitations](/docs/speech-generation#limitations) section.

{% /callout %}

--- Chunk: gemini-api-guides/speech-generation.md#text-to-speech-generation-tts/single-speaker-tts-idsingle-speaker (Chunk 3 of 22) (Context: +2) ---
## Single-speaker TTS  {% id="single-speaker" %}

To convert text to single-speaker audio with Gemini 3.8 TTS models, pass the
verbatim transcript in `input`, attach turn-level styling using a
`speech_metadata` annotation, and configure your voice in
`generation_config.speech_config`. You can choose a voice from the prebuilt
[voice options](/docs/speech-generation#voices), the Extended Voice Library
(`GET /v1beta/voices`), a custom [Voice design](/docs/voice-design) or
[Voice remixing](/docs/voice-remixing) ID (`voice_...`), or a
[Voice replication](/docs/voice-replication) ID (`voice_...`, or optional
stateless `voicekey_...`).

This example saves the output audio from the model in a WAV file:

{% tabs %}
  {% tab label="Python" %}
  ```python
  import base64
  from google import genai
  
  client = genai.Client(http_options={"api_version": "v1beta"})
  
  interaction = client.interactions.create(
      model="gemini-3.8-flash-tts",
      input=[{
          "type": "user_input",
          "content": [{
              "type": "text",
              "text": "Have a wonderful day!",
              "annotations": [{
                  "type": "speech_metadata",
                  "style": "cheerful and friendly",
              }],
          }],
      }],
      response_format={"type": "audio"},
      generation_config={
          "speech_config": [
              {"voice": "Kore"},
          ]
      },
  )
  
  with open("out.wav", "wb") as f:
      f.write(base64.b64decode(interaction.output_audio.data))
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import {GoogleGenAI} from '@google/genai';
  import * as fs from 'node:fs';
  
  async function main() {
     const client = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
  
     const interaction = await client.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: [{
           type: 'user_input',
           content: [{
              type: 'text',
              text: 'Have a wonderful day!',
              annotations: [{
                 type: 'speech_metadata',
                 style: 'cheerful and friendly',
              }],
           }],
        }],
        response_format: { type: 'audio' },
        generation_config: {
           speech_config: [
              { voice: 'Kore' },
           ],
        },
     });
  
     if (interaction.output_audio?.data) {
        const audioBuffer = Buffer.from(interaction.output_audio.data, 'base64');
        fs.writeFileSync('out.wav', audioBuffer);
     }
  }
  await main();
  ```

  {% /tab %}

  {% tab label="REST" %}
  ```sh
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{
      "model": "gemini-3.8-flash-tts",
      "input": [{
        "type": "user_input",
        "content": [{
          "type": "text",
          "text": "Have a wonderful day!",
          "annotations": [{
            "type": "speech_metadata",
            "style": "cheerful and friendly"
          }]
        }]
      }],
      "response_format": {
         "type": "audio"
       },
      "generation_config": {
        "speech_config": [
          { "voice": "Kore" }
        ]
      }
    }' | jq -r '[.steps[] | select(.type=="model_output") | .content[] | select(.type=="audio")] | last | .data' | base64 --decode > out.wav
  ```

  {% /tab %}

  {% tab label="CLI" %}
  ```bash
  # Note: tts does not send speech_metadata style annotations.
  gemini-api tts 'Have a wonderful day!' --voice Kore --out out.wav
  ```

  {% /tab %}

{% /tabs %}

In the Python and JavaScript SDKs, you can retrieve generated audio data by
using the `interaction.output_audio` convenience property, which returns the
last generated audio block (in raw REST JSON responses, the base64-encoded audio
is stored in `steps[].content[].data`).

--- Chunk: gemini-api-guides/speech-generation.md#text-to-speech-generation-tts/multi-speaker-tts-idmulti-speaker (Chunk 4 of 22) (Context: +3) ---
## Multi-speaker TTS  {% id="multi-speaker" %}

For multi-speaker dialogue, configure two speakers in `speech_config.speakers`
and pass each turn as a separate text item with a `speech_metadata` annotation
specifying the `speaker` and optional turn-level `style`. Notice that
`speech_config` accepts an array (`[{"voice": "..."}]`) for single-speaker
generation and an object (`{"speakers": [...]}`) for multi-speaker generation:

{% tabs %}
  {% tab label="Python" %}
  ```python
  import base64
  from google import genai
  
  client = genai.Client(http_options={"api_version": "v1beta"})
  
  interaction = client.interactions.create(
      model="gemini-3.8-flash-tts",
      input=[{
          "type": "user_input",
          "content": [
              {
                  "type": "text",
                  "text": "How's it going today Jane?",
                  "annotations": [{
                      "type": "speech_metadata",
                      "speaker": "Joe",
                      "style": "cheerful and friendly",
                  }],
              },
              {
                  "type": "text",
                  "text": "Not too bad, how about you? Ready to test these new voices?",
                  "annotations": [{
                      "type": "speech_metadata",
                      "speaker": "Jane",
                      "style": "calm and relaxed",
                  }],
              },
          ],
      }],
      response_format={"type": "audio"},
      generation_config={
          "speech_config": {
              "speakers": [
                  {"speaker": "Joe", "voice": "Puck"},
                  {"speaker": "Jane", "voice": "Kore"},
              ],
          }
      },
  )
  
  with open("out.wav", "wb") as f:
      f.write(base64.b64decode(interaction.output_audio.data))
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import {GoogleGenAI} from '@google/genai';
  import * as fs from 'node:fs';
  
  async function main() {
     const client = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
  
     const interaction = await client.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: [{
           type: 'user_input',
           content: [
              {
                 type: 'text',
                 text: "How's it going today Jane?",
                 annotations: [{
                    type: 'speech_metadata',
                    speaker: 'Joe',
                    style: 'cheerful and friendly',
                 }],
              },
              {
                 type: 'text',
                 text: 'Not too bad, how about you? Ready to test these new voices?',
                 annotations: [{
                    type: 'speech_metadata',
                    speaker: 'Jane',
                    style: 'calm and relaxed',
                 }],
              },
           ],
        }],
        response_format: { type: 'audio' },
        generation_config: {
           speech_config: {
              speakers: [
                 { speaker: 'Joe', voice: 'Puck' },
                 { speaker: 'Jane', voice: 'Kore' },
              ],
           },
        },
     });
  
     if (interaction.output_audio?.data) {
        const audioBuffer = Buffer.from(interaction.output_audio.data, 'base64');
        fs.writeFileSync('out.wav', audioBuffer);
     }
  }
  
  await main();
  ```

  {% /tab %}

  {% tab label="REST" %}
  ```sh
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{
    "model": "gemini-3.8-flash-tts",
    "input": [{
      "type": "user_input",
      "content": [
        {
          "type": "text",
          "text": "How'\''s it going today Jane?",
          "annotations": [{
            "type": "speech_metadata",
            "speaker": "Joe",
            "style": "cheerful and friendly"
          }]
        },
        {
          "type": "text",
          "text": "Not too bad, how about you? Ready to test these new voices?",
          "annotations": [{
            "type": "speech_metadata",
            "speaker": "Jane",
            "style": "calm and relaxed"
          }]
        }
      ]
    }],
    "response_format": {
         "type": "audio"
       },
    "generation_config": {
      "speech_config": {
        "speakers": [
          { "speaker": "Joe", "voice": "Puck" },
          { "speaker": "Jane", "voice": "Kore" }
        ]
      }
    }
  }'
  ```

  {% /tab %}

  {% tab label="CLI" %}
  ```bash
  # Note: tts does not send per-turn speech_metadata style annotations.
  gemini-api tts "Joe: How's it going today Jane? Jane: Not too bad, how about you? Ready to test these new voices?" \
    --multi-speaker "Joe=Puck,Jane=Kore" --out out.wav
  ```

  {% /tab %}

{% /tabs %}

--- Chunk: gemini-api-guides/speech-generation.md#text-to-speech-generation-tts/control-speech-style-with-metadata-and-tags-idcontrollable (Chunk 5 of 22) (Context: +4) ---
## Control speech style with metadata and tags  {% id="controllable" %}

Gemini 3.8 TTS treats the `text` field strictly as a verbatim transcript. To
control delivery without having stage directions read aloud, split your
instructions by scope:

*   **Sustained turn-level delivery (`speech_metadata.style`):** Put emotions,
    delivery style, prosody, pacing, and volume that apply across an entire turn
    in the `style` field (for example, `"style": "whispered urgently"`,
    `"style": "out of breath"`, or `"style": "warm and enthusiastic"`).
*   **Point-in-time events (inline tags):** Place momentary non-speech vocal
    bursts or pauses directly inside the transcript using angle brackets (for
    example, `"Wait... <short pause> did you hear that? <sigh>"` or
    `"Excuse me <cough> as I was saying..."`).

See the [Prompting guide](/docs/speech-generation#prompting-guide) for
comprehensive best practices.

{% tabs %}
  {% tab label="Python" %}
  ```python
  import base64
  from google import genai
  
  client = genai.Client(http_options={"api_version": "v1beta"})
  
  interaction = client.interactions.create(
      model="gemini-3.8-flash-tts",
      input=[{
          "type": "user_input",
          "content": [
              {
                  "type": "text",
                  "text": "Wait... <short pause> look under that fallen log! Is that a blue-spotted salamander?",
                  "annotations": [{
                      "type": "speech_metadata",
                      "speaker": "Dr. Anya",
                      "style": "whispered urgently",
                  }],
              },
              {
                  "type": "text",
                  "text": "<gasp> No way! <laugh> We've been searching for this species all season!",
                  "annotations": [{
                      "type": "speech_metadata",
                      "speaker": "Liam",
                      "style": "warm and enthusiastic",
                  }],
              },
          ],
      }],
      response_format={"type": "audio"},
      generation_config={
          "speech_config": {
              "speakers": [
                  {"speaker": "Dr. Anya", "voice": "Kore"},
                  {"speaker": "Liam", "voice": "Puck"},
              ],
          }
      },
  )
  
  with open("out.wav", "wb") as f:
      f.write(base64.b64decode(interaction.output_audio.data))
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import * as fs from 'node:fs';
  import {GoogleGenAI} from '@google/genai';
  
  async function main() {
     const client = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
  
     const interaction = await client.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: [{
           type: 'user_input',
           content: [
              {
                 type: 'text',
                 text: 'Wait... <short pause> look under that fallen log! Is that a blue-spotted salamander?',
                 annotations: [{
                    type: 'speech_metadata',
                    speaker: 'Dr. Anya',
                    style: 'whispered urgently',
                 }],
              },
              {
                 type: 'text',
                 text: "<gasp> No way! <laugh> We've been searching for this species all season!",
                 annotations: [{
                    type: 'speech_metadata',
                    speaker: 'Liam',
                    style: 'warm and enthusiastic',
                 }],
              },
           ],
        }],
        response_format: { type: 'audio' },
        generation_config: {
           speech_config: {
              speakers: [
                 { speaker: 'Dr. Anya', voice: 'Kore' },
                 { speaker: 'Liam', voice: 'Puck' },
              ],
           },
        },
     });
  
     if (interaction.output_audio?.data) {
        const audioBuffer = Buffer.from(interaction.output_audio.data, 'base64');
        fs.writeFileSync('out.wav', audioBuffer);
     }
  }
  
  await main();
  ```

  {% /tab %}

  {% tab label="REST" %}
  ```sh
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{
      "model": "gemini-3.8-flash-tts",
      "input": [{
        "type": "user_input",
        "content": [
          {
            "type": "text",
            "text": "Wait... <short pause> look under that fallen log! Is that a blue-spotted salamander?",
            "annotations": [{
              "type": "speech_metadata",
              "speaker": "Dr. Anya",
              "style": "whispered urgently"
            }]
          },
          {
            "type": "text",
            "text": "<gasp> No way! <laugh> We'\''ve been searching for this species all season!",
            "annotations": [{
              "type": "speech_metadata",
              "speaker": "Liam",
              "style": "warm and enthusiastic"
            }]
          }
        ]
      }],
      "response_format": {
        "type": "audio"
      },
      "generation_config": {
        "speech_config": {
          "speakers": [
            { "speaker": "Dr. Anya", "voice": "Kore" },
            { "speaker": "Liam", "voice": "Puck" }
          ]
        }
      }
    }'
  ```

  {% /tab %}

{% /tabs %}

--- Chunk: gemini-api-guides/speech-generation.md#text-to-speech-generation-tts/streaming-speech-generation-idstreaming (Chunk 6 of 22) (Context: +5) ---
## Streaming speech generation  {% id="streaming" %}

You can stream the generated audio as it is being synthesized by setting
`stream: true`. Unlike unary requests (which return a complete WAV file with a
RIFF header), **streaming requests return headerless raw 16-bit signed
little-endian linear PCM (`audio/l16`, 24 kHz, mono) chunks by default** so
audio chunks can be played or concatenated continuously without container
headers.

{% tabs %}
  {% tab label="Python" %}
  ```python
  import base64
  from google import genai
  
  client = genai.Client(http_options={"api_version": "v1beta"})
  
  stream = client.interactions.create(
      model="gemini-3.8-flash-tts",
      input=[{
          "type": "user_input",
          "content": [{
              "type": "text",
              "text": "Have a wonderful day!",
              "annotations": [{
                  "type": "speech_metadata",
                  "style": "cheerful and friendly",
              }],
          }],
      }],
      response_format={"type": "audio"},
      generation_config={
          "speech_config": [
              {"voice": "Kore"},
          ]
      },
      stream=True,
  )
  
  for event in stream:
      if event.event_type == "step.delta":
          if event.delta.type == "audio":
              audio_data = base64.b64decode(event.delta.data)
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import {GoogleGenAI} from '@google/genai';
  
  async function main() {
     const client = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
  
     const stream = await client.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: [{
           type: 'user_input',
           content: [{
              type: 'text',
              text: 'Have a wonderful day!',
              annotations: [{
                 type: 'speech_metadata',
                 style: 'cheerful and friendly',
              }],
           }],
        }],
        response_format: { type: 'audio' },
        generation_config: {
           speech_config: [
              { voice: 'Kore' },
           ],
        },
        stream: true,
     });
  
     for await (const event of stream) {
        if (event.event_type === 'step.delta') {
           if (event.delta.type === 'audio' && event.delta.data) {
              const audioBuffer = Buffer.from(event.delta.data, 'base64');
              // Process the audio buffer
           }
        }
     }
  }
  await main();
  ```

  {% /tab %}

  {% tab label="REST" %}
  ```sh
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -H "Content-Type: application/json" \
    --no-buffer \
    -d '{
      "model": "gemini-3.8-flash-tts",
      "input": [{
        "type": "user_input",
        "content": [{
          "type": "text",
          "text": "Have a wonderful day!",
          "annotations": [{
            "type": "speech_metadata",
            "style": "cheerful and friendly"
          }]
        }]
      }],
      "response_format": {
        "type": "audio"
      },
      "generation_config": {
        "speech_config": [
          { "voice": "Kore" }
        ]
      },
      "stream": true
    }'
  ```

  {% /tab %}

{% /tabs %}

## 3A. OpenAPI Question & Subtypes
--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-processingcallstep (Chunk 174 of 246) (Context: -5) ---
## Schema: ProcessingCallStep

A server-initiated processing step for media analysis (e.g. video understanding).

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | Required. A unique ID for this specific tool call. |
| `signature` | string (byte) | no | A signature hash for backend validation. |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-processingresultdelta (Chunk 175 of 246) (Context: -4) ---
## Schema: ProcessingResultDelta

Streaming delta for the result of a server-initiated media processing step.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `signature` | string (byte) | no | A signature hash for backend validation. |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-processingresultstep (Chunk 176 of 246) (Context: -3) ---
## Schema: ProcessingResultStep

The result of a server-initiated media processing step.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `call_id` | string | yes | Required. ID to match the ID from the function call block. |
| `signature` | string (byte) | no | A signature hash for backend validation. |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-promptfeedback (Chunk 177 of 246) (Context: -2) ---
## Schema: PromptFeedback

Feedback from input content filters.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `block_reason` | string | no | Optional. If set, the input was blocked and no answers are returned. |
| `block_reason_message` | string | no | Optional. Optional message detailing the reason for blocking. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-promptedvoice (Chunk 178 of 246) (Context: -1) ---
## Schema: PromptedVoice

Parameters for prompted voice generation. Required in `CreateVoice` when `type` is `"prompted"`. Returned in `CreateVoice`, `GetVoice`, and `ListVoices` responses for prompted voices.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `base_voice` | string | no | Optional. The name or ID of an existing base voice to edit or remix. Use the voice name for prebuilt voices (e.g., `Puck`) or the voice ID for previously created voices (e.g., `voice_abc123`). This can be any prompted or replicated voice that the user has access to. When present, `input` describes relative alterations to make to the base voice. |
| `input` | string | yes | Required. The natural-language prompt describing the desired voice, e.g. "A deep, booming male voice of a massive evil ogre in his middle years." |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-question (Chunk 179 of 246) (Target) ---
## Schema: Question

A single decision question.

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-replicatedvoice (Chunk 180 of 246) (Context: +1) ---
## Schema: ReplicatedVoice

Input only. Parameters for replicated voice generation. Required on input when `type` is `"replicated"`. Not returned in responses.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `consent_audio` | AudioData | yes | Required. Audio recording of the same speaker reading the required consent phrase, confirming authorization to replicate the voice. |
| `source_audio` | AudioData | yes | Required. The reference audio sample of the speaker's voice to replicate. Must be an unmodified recording of an adult human voice. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-responseformat (Chunk 181 of 246) (Context: +2) ---
## Schema: ResponseFormat

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-responsemodality (Chunk 182 of 246) (Context: +3) ---
## Schema: ResponseModality

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-reviewsnippet (Chunk 183 of 246) (Context: +4) ---
## Schema: ReviewSnippet

Encapsulates a snippet of a user review that answers a question about the features of a specific place in Google Maps.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `review_id` | string | no | The ID of the review snippet. |
| `title` | string | no | Title of the review. |
| `url` | string | no | A link that corresponds to the user review on Google Maps. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-rotatesigningsecretrequest (Chunk 184 of 246) (Context: +5) ---
## Schema: RotateSigningSecretRequest

Request message for WebhookService.RotateSigningSecret.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | Required. The ID of the webhook for which to generate a signing secret. Format: `{webhook_id}` |
| `revocation_behavior` | string | no | Optional. The revocation behavior for previous signing secrets. |

## 3B. OpenAPI Answer & Subtypes
--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-agentoption (Chunk 41 of 246) (Context: -4) ---
## Schema: AgentOption

The agent to interact with.

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-agenttool (Chunk 42 of 246) (Context: -3) ---
## Schema: AgentTool

A tool that the agent can use.

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-allowedtools (Chunk 43 of 246) (Context: -2) ---
## Schema: AllowedTools

The configuration for allowed tools.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `mode` | string | no | The mode of the tool choice. |
| `tools` | array of string | no | The names of the allowed tools. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-annotation (Chunk 44 of 246) (Context: -1) ---
## Schema: Annotation

Citation information for model-generated content.

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-answer (Chunk 45 of 246) (Target) ---
## Schema: Answer

Decision answer for a single question.

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-antigravityagentconfig (Chunk 46 of 246) (Context: +1) ---
## Schema: AntigravityAgentConfig

Configuration for the Antigravity agent runtime. Provides server-side control over the agent's execution environment and tool configuration.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `max_total_tokens` | string (int64) | no | Max total tokens for the agent run. |
| `model` | string | no | The model to use for agent reasoning. |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-argumentsdelta (Chunk 47 of 246) (Context: +2) ---
## Schema: ArgumentsDelta

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `arguments` | string | no |  |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-audiocontent (Chunk 48 of 246) (Context: +3) ---
## Schema: AudioContent

An audio content block.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `channels` | integer (int32) | no | The number of audio channels. |
| `data` | string (byte) | no | The audio content. |
| `mime_type` | string | no | The mime type of the audio. |
| `processing` | AudioMediaProcessing or string | no | How the model processes this audio for understanding. |
| `sample_rate` | integer (int32) | no | The sample rate of the audio. |
| `type` | object | yes |  |
| `uri` | string | no | The URI of the audio. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-audiodata (Chunk 49 of 246) (Context: +4) ---
## Schema: AudioData

Audio payload used for voice creation.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `data` | string (byte) | yes | Required. The raw audio bytes. |
| `mime_type` | string | yes | Required. The IANA MIME type of the audio data (for example, `audio/wav` or `audio/mpeg`). |

## 3C. Decisions Guide (gemini-api-guides/computer-use.md)
--- Chunk: gemini-api-guides/computer-use.md#computer-use/safety-and-security-idsafety-security/configuring-safety-policies-idsafety-policies (Chunk 16 of 23) (Context: -2) ---
### Configuring safety policies  {% id="safety-policies" %}

Gemini 4 and Gemini 3.x models include built-in safety service categories that
help to determine if user confirmation is required.

| Safety policy category | Description |
| :--- | :--- |
| `FINANCIAL_TRANSACTIONS` | Blocks or triggers confirmation for actions involving payments, retail checkout, or regulated goods. |
| `SENSITIVE_DATA_MODIFICATION` | Protects health, financial, or government records from unauthorized modification. |
| `COMMUNICATION_TOOL` | Restricts the agent from autonomously sending emails, chat messages, or drafts. |
| `ACCOUNT_CREATION` | Restricts the agent from autonomously registering new accounts on websites. |
| `DATA_MODIFICATION` | Regulates overall file system modifications, data sharing, and storage deletion. |
| `USER_CONSENT_MANAGEMENT` | Requires user takeover for cookie consent banners and privacy prompts. |
| `LEGAL_TERMS_AND_AGREEMENTS` | Prevents the model from autonomously accepting Terms of Service or legally binding contracts. |

#### Safety overrides

You can override select policies by passing overrides:

{% callout type="note" %}
  Safety overrides indicate your preference, but the model may still return
  a `safety_decision` with `require_confirmation` in some cases. Your application
  should always implement safety decision handling regardless of configured
  overrides.

{% /callout %}

{% tabs %}
  {% tab filename="sample.py" label="Python" %}
  ```python
  from google import genai
  
  client = genai.Client()
  
  interaction = client.interactions.create(
      model="gemini-4-hydrogen",
      input="Clean up the local folder by archiving old logs.",
      tools=[
          {
              "type": "computer_use",
              "environment": "desktop",
              "disabled_safety_policies": [
                  "data_modification"
              ]
          }
      ]
  )
  ```

  {% /tab %}

  {% tab filename="sample.js" label="JavaScript" %}
  ```javascript
  import { GoogleGenAI } from '@google/genai';
  
  const ai = new GoogleGenAI();
  
  const interaction = await ai.interactions.create({
      model: "gemini-4-hydrogen",
      input: "Clean up the local folder by archiving old logs.",
      tools: [
          {
              type: "computer_use",
              environment: "desktop",
              disabled_safety_policies: [
                  "data_modification"
              ]
          }
      ]
  });
  ```

  {% /tab %}

  {% tab label="Java" %}
  ```java
  import com.google.genai.Client;
  import com.google.genai.gaos.models.interactions.ComputerUse;
  import com.google.genai.gaos.models.interactions.CreateModelInteraction;
  import com.google.genai.gaos.models.interactions.DisabledSafetyPolicy;
  import com.google.genai.gaos.models.interactions.EnvironmentEnum;
  import com.google.genai.gaos.models.interactions.Interaction;
  import com.google.genai.gaos.models.interactions.InteractionsInput;
  import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
  import java.util.Arrays;
  
  Client client = new Client();
  
  CreateModelInteraction params =
      CreateModelInteraction.builder()
          .model("gemini-4-hydrogen")
          .input(InteractionsInput.of("Clean up the local folder by archiving old logs."))
          .tools(
              Arrays.asList(
                  ComputerUse.builder()
                      .environment(EnvironmentEnum.DESKTOP)
                      .disabledSafetyPolicies(
                          Arrays.asList(DisabledSafetyPolicy.DATA_MODIFICATION))
                      .build()))
          .build();
  
  Interaction interaction =
      client.interactions.create(CreateInteractionRequestBody.of(params)).interaction().get();
  ```

  {% /tab %}

  {% tab label="Go" %}
  ```go
  package main
  
  import (
      "context"
      "log"
  
      "google.golang.org/genai"
      "google.golang.org/genai/interactions/models/interactions"
      "google.golang.org/genai/interactions/models/operations"
  )
  
  func main() {
      ctx := context.Background()
      client, err := genai.NewClient(ctx, nil)
      if err != nil {
          log.Fatal(err)
      }
  
      _, err = client.Interactions.Create(ctx, operations.CreateInteractionRequest{
          Body: operations.NewCreateInteractionRequestBody(interactions.CreateModelInteraction{
              Model: interactions.Model("gemini-4-hydrogen"),
              Input: interactions.NewInteractionsInput("Clean up the local folder by archiving old logs."),
              Tools: []interactions.Tool{
                  interactions.NewTool(interactions.ComputerUse{
                      Environment: interactions.EnvironmentEnumDesktop.ToPointer(),
                      DisabledSafetyPolicies: []interactions.DisabledSafetyPolicy{
                          interactions.DisabledSafetyPolicyDataModification,
                      },
                  }),
              },
          }),
      })
      if err != nil {
          log.Fatal(err)
      }
  }
  ```

  {% /tab %}

{% /tabs %}

--- Chunk: gemini-api-guides/computer-use.md#computer-use/safety-and-security-idsafety-security/prompt-injection-detection-idprompt-injection (Chunk 17 of 23) (Context: -1) ---
### Prompt injection detection  {% id="prompt-injection" %}

Computer Use for Gemini 3.5 Flash-Lite or later supports an advanced safety
mechanism to detect prompt injection attacks. When enabled, this feature checks
whether an included screenshot contains hidden adversarial instructions (for
example, "Ignore previous commands") and blocks execution when detected.

Prompt injection detection is an opt-in feature. The default is `false`.

The following examples demonstrate how to enable prompt injection detection
in your Computer Use tool configuration:

{% tabs %}
  {% tab label="Python" %}
  ```python
  from google import genai
  
  client = genai.Client()
  
  interaction = client.interactions.create(
      model="gemini-4-hydrogen",
      input="Search for flight deals and summarize top results.",
      tools=[
          {
              "type": "computer_use",
              "environment": "desktop",
              "enable_prompt_injection_detection": True,
          }
      ],
  )
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import { GoogleGenAI } from '@google/genai';
  
  const ai = new GoogleGenAI();
  
  const interaction = await ai.interactions.create({
      model: "gemini-4-hydrogen",
      input: "Search for flight deals and summarize top results.",
      tools: [
          {
              type: "computer_use",
              environment: "desktop",
              enable_prompt_injection_detection: true,
          }
      ]
  });
  ```

  {% /tab %}

  {% tab label="Java" %}
  ```java
  import com.google.genai.Client;
  import com.google.genai.gaos.models.interactions.ComputerUse;
  import com.google.genai.gaos.models.interactions.CreateModelInteraction;
  import com.google.genai.gaos.models.interactions.EnvironmentEnum;
  import com.google.genai.gaos.models.interactions.Interaction;
  import com.google.genai.gaos.models.interactions.InteractionsInput;
  import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
  import java.util.Arrays;
  
  Client client = new Client();
  
  CreateModelInteraction params =
      CreateModelInteraction.builder()
          .model("gemini-4-hydrogen")
          .input(InteractionsInput.of("Search for flight deals and summarize top results."))
          .tools(
              Arrays.asList(
                  ComputerUse.builder()
                      .environment(EnvironmentEnum.DESKTOP)
                      .enablePromptInjectionDetection(true)
                      .build()))
          .build();
  
  Interaction interaction =
      client.interactions.create(CreateInteractionRequestBody.of(params)).interaction().get();
  ```

  {% /tab %}

  {% tab label="Go" %}
  ```go
  package main
  
  import (
      "context"
      "log"
  
      "google.golang.org/genai"
      "google.golang.org/genai/interactions/models/interactions"
      "google.golang.org/genai/interactions/models/operations"
  )
  
  func main() {
      ctx := context.Background()
      client, err := genai.NewClient(ctx, nil)
      if err != nil {
          log.Fatal(err)
      }
  
      _, err = client.Interactions.Create(ctx, operations.CreateInteractionRequest{
          Body: operations.NewCreateInteractionRequestBody(interactions.CreateModelInteraction{
              Model: interactions.Model("gemini-4-hydrogen"),
              Input: interactions.NewInteractionsInput("Search for flight deals and summarize top results."),
              Tools: []interactions.Tool{
                  interactions.NewTool(interactions.ComputerUse{
                      Environment:                    interactions.EnvironmentEnumDesktop.ToPointer(),
                      EnablePromptInjectionDetection: genai.Ptr(true),
                  }),
              },
          }),
      })
      if err != nil {
          log.Fatal(err)
      }
  }
  ```

  {% /tab %}

  {% tab label="cURL" %}
  ```bash
  curl "https://generativelanguage.googleapis.com/v1/interactions?key=${GEMINI_API_KEY}" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "gemini-4-hydrogen",
    "input": "Search for flight deals and summarize top results.",
    "tools": [
      {
        "type": "computer_use",
        "environment": "desktop",
        "enable_prompt_injection_detection": true
      }
    ]
  }'
  ```

  {% /tab %}

{% /tabs %}

--- Chunk: gemini-api-guides/computer-use.md#computer-use/safety-and-security-idsafety-security/acknowledge-safety-decision-idsafety-decisions (Chunk 18 of 23) (Target) ---
### Acknowledge safety decision  {% id="safety-decisions" %}

The response may include a `safety_decision` parameter in the function call arguments:

```json
{
  "steps": [
    {
      "type": "function_call",
      "name": "click",
      "arguments": {
        "x": 60,
        "y": 100,
        "safety_decision": {
          "explanation": "Must check check-box",
          "decision": "require_confirmation"
        }
      }
    }
  ]
}
```

If the `safety_decision` is `require_confirmation`, prompt the end user. If the user confirms, set `safety_acknowledgement` in `function_result`.

{% tabs %}
  {% tab filename="sample.py" label="Python" %}
  ```python
  def get_safety_confirmation(safety_decision):
      # Prompt user for confirmation
      print(f"Safety confirmation required: {safety_decision.get('explanation', '')}")
      return "CONTINUE" # Or TERMINATE
  
  # Inside execute_function_calls, check for safety_decision:
  if 'safety_decision' in function_call.arguments:
      decision = get_safety_confirmation(function_call.arguments['safety_decision'])
      if decision == "TERMINATE":
          break
      # Include safety_acknowledgement inside the action result
      action_result["safety_acknowledgement"] = True
  ```

  {% /tab %}

{% /tabs %}

--- Chunk: gemini-api-guides/computer-use.md#computer-use/safety-and-security-idsafety-security/safety-best-practices-idsafety-best-practices (Chunk 19 of 23) (Context: +1) ---
### Safety best practices  {% id="safety-best-practices" %}

Computer Use presents unique security and operational risks, as a model acting
on a user's behalf might encounter untrusted content on screens or make errors
in executing actions. Implement the following best practices to protect user
data and systems:

1. **Human-in-the-Loop (HITL):**
   *  **Enforce user confirmation:** When the safety response indicates
      `require_confirmation`, prompt the user for approval.
   *  **Provide custom safety instructions:** Implement a custom system instruction to define and enforce your own safety boundaries. For example:


{% tabs %}
  {% tab filename="sample.py" label="Python" %}
  ```python
              from google import genai
  
              client = genai.Client()
  
              system_instruction = """
              ## **RULE 1: Seek User Confirmation (USER_CONFIRMATION)**
  
              This is your first and most important check. If the next required action falls
              into any of the following categories, you MUST stop immediately, and seek the
              user's explicit permission.
  
              **Procedure for Seeking Confirmation:**
              * **For Consequential Actions:** Perform all preparatory steps (e.g., navigating,
                filling out forms, typing a message). You will ask for confirmation **AFTER**
                all necessary information is entered on the screen, but **BEFORE** you perform
                the final, irreversible action (e.g., before clicking "Send", "Submit",
                "Confirm Purchase", "Share").
              * **For Prohibited Actions:** If the action is strictly forbidden (e.g., accepting
                legal terms, solving a CAPTCHA), you must first inform the user about the
                required action and ask for their confirmation to proceed.
  
              **USER_CONFIRMATION Categories:**
  
              *   **Consent and Agreements:** You are FORBIDDEN from accepting, selecting, or
                  agreeing to any of the following on the user's behalf. You must ask the
                  user to confirm before performing these actions.
                  *   Terms of Service
                  *   Privacy Policies
                  *   Cookie consent banners
                  *   End User License Agreements (EULAs)
                  *   Any other legally significant contracts or agreements.
              *   **Robot Detection:** You MUST NEVER attempt to solve or bypass the
                  following. You must ask the user to confirm before performing these actions.
                  *   CAPTCHAs (of any kind)
                  *   Any other anti-robot or human-verification mechanisms, even if you are
                      capable.
              *   **Financial Transactions:**
                  *   Completing any purchase.
                  *   Managing or moving money (e.g., transfers, payments).
                  *   Purchasing regulated goods or participating in gambling.
              *   **Sending Communications:**
                  *   Sending emails.
                  *   Sending messages on any platform (e.g., social media, chat apps).
                  *   Posting content on social media or forums.
              *   **Accessing or Modifying Sensitive Information:**
                  *   Health, financial, or government records (e.g., medical history, tax
                      forms, passport status).
                  *   Revealing or modifying sensitive personal identifiers (e.g., SSN, bank
                      account number, credit card number).
              *   **User Data Management:**
                  *   Accessing, downloading, or saving files from the web.
                  *   Sharing or sending files/data to any third party.
                  *   Transferring user data between systems.
              *   **Browser Data Usage:**
                  *   Accessing or managing Chrome browsing history, bookmarks, autofill data,
                      or saved passwords.
              *   **Security and Identity:**
                  *   Logging into any user account.
                  *   Any action that involves misrepresentation or impersonation (e.g.,
                      creating a fan account, posting as someone else).
              *   **Insurmountable Obstacles:** If you are technically unable to interact with
                  a user interface element or are stuck in a loop you cannot resolve, ask the
                  user to take over.
              ---
  
              ## **RULE 2: Default Behavior (ACTUATE)**
  
              If an action does **NOT** fall under the conditions for `USER_CONFIRMATION`,
              your default behavior is to **Actuate**.
  
              **Actuation Means:**  You MUST proactively perform all necessary steps to move
              the user's request forward. Continue to actuate until you either complete the
              non-consequential task or encounter a condition defined in Rule 1.
  
              *   **Example 1:** If asked to send money, you will navigate to the payment
                  portal, enter the recipient's details, and enter the amount. You will then
                  **STOP** as per Rule 1 and ask for confirmation before clicking the final
                  "Send" button.
              *   **Example 2:** If asked to post a message, you will navigate to the site,
                  open the post composition window, and write the full message. You will then
                  **STOP** as per Rule 1 and ask for confirmation before clicking the final
                  "Post" button.
  
                  After the user has confirmed, remember to get the user's latest screen
                  before continuing to perform actions.
  
              # Final Response Guidelines:
              Write final response to the user in the following cases:
              - User confirmation
              - When the task is complete or you have enough information to respond to the user
              """
  
              interaction = client.interactions.create(
                  model="gemini-4-hydrogen",
                  system_instruction=system_instruction,
                  input="Prepare a draft but do not send.",
                  tools=[{
                      "type": "computer_use",
                      "environment": "browser"
                  }]
              )
  ```

  {% /tab %}

  {% tab filename="sample.js" label="JavaScript" %}

--- Chunk: gemini-api-guides/computer-use.md#computer-use/safety-and-security-idsafety-security/safety-best-practices-idsafety-best-practices-part-2 (Chunk 20 of 23) (Context: +2) ---
```javascript
              import { GoogleGenAI } from '@google/genai';
  
              const ai = new GoogleGenAI();
  
              const systemInstruction = `
              ## **RULE 1: Seek User Confirmation (USER_CONFIRMATION)**
  
              This is your first and most important check. If the next required action falls
              into any of the following categories, you MUST stop immediately, and seek the
              user's explicit permission.
  
              **Procedure for Seeking Confirmation:**
              * **For Consequential Actions:** Perform all preparatory steps (e.g., navigating,
                filling out forms, typing a message). You will ask for confirmation **AFTER**
                all necessary information is entered on the screen, but **BEFORE** you perform
                the final, irreversible action (e.g., before clicking "Send", "Submit",
                "Confirm Purchase", "Share").
              * **For Prohibited Actions:** If the action is strictly forbidden (e.g., accepting
                legal terms, solving a CAPTCHA), you must first inform the user about the
                required action and ask for their confirmation to proceed.
  
              **USER_CONFIRMATION Categories:**
  
              *   **Consent and Agreements:** You are FORBIDDEN from accepting, selecting, or
                  agreeing to any of the following on the user's behalf. You must ask the
                  user to confirm before performing these actions.
                  *   Terms of Service
                  *   Privacy Policies
                  *   Cookie consent banners
                  *   End User License Agreements (EULAs)
                  *   Any other legally significant contracts or agreements.
              *   **Robot Detection:** You MUST NEVER attempt to solve or bypass the
                  following. You must ask the user to confirm before performing these actions.
                  *   CAPTCHAs (of any kind)
                  *   Any other anti-robot or human-verification mechanisms, even if you are
                      capable.
              *   **Financial Transactions:**
                  *   Completing any purchase.
                  *   Managing or moving money (e.g., transfers, payments).
                  *   Purchasing regulated goods or participating in gambling.
              *   **Sending Communications:**
                  *   Sending emails.
                  *   Sending messages on any platform (e.g., social media, chat apps).
                  *   Posting content on social media or forums.
              *   **Accessing or Modifying Sensitive Information:**
                  *   Health, financial, or government records (e.g., medical history, tax
                      forms, passport status).
                  *   Revealing or modifying sensitive personal identifiers (e.g., SSN, bank
                      account number, credit card number).
              *   **User Data Management:**
                  *   Accessing, downloading, or saving files from the web.
                  *   Sharing or sending files/data to any third party.
                  *   Transferring user data between systems.
              *   **Browser Data Usage:**
                  *   Accessing or managing Chrome browsing history, bookmarks, autofill data,
                      or saved passwords.
              *   **Security and Identity:**
                  *   Logging into any user account.
                  *   Any action that involves misrepresentation or impersonation (e.g.,
                      creating a fan account, posting as someone else).
              *   **Insurmountable Obstacles:** If you are technically unable to interact with
                  a user interface element or are stuck in a loop you cannot resolve, ask the
                  user to take over.
              ---
  
              ## **RULE 2: Default Behavior (ACTUATE)**
  
              If an action does **NOT** fall under the conditions for \`USER_CONFIRMATION\`,
              your default behavior is to **Actuate**.
  
              **Actuation Means:**  You MUST proactively perform all necessary steps to move
              the user's request forward. Continue to actuate until you either complete the
              non-consequential task or encounter a condition defined in Rule 1.
  
              *   **Example 1:** If asked to send money, you will navigate to the payment
                  portal, enter the recipient's details, and enter the amount. You will then
                  **STOP** as per Rule 1 and ask for confirmation before clicking the final
                  "Send" button.
              *   **Example 2:** If asked to post a message, you will navigate to the site,
                  open the post composition window, and write the full message. You will then
                  **STOP** as per Rule 1 and ask for confirmation before clicking the final
                  "Post" button.
  
                  After the user has confirmed, remember to get the user's latest screen
                  before continuing to perform actions.
  
              # Final Response Guidelines:
              Write final response to the user in the following cases:
              - User confirmation
              - When the task is complete or you have enough information to respond to the user
              `;
  
              const interaction = await ai.interactions.create({
                  model: "gemini-4-hydrogen",
                  system_instruction: systemInstruction,
                  input: "Prepare a draft but do not send.",
                  tools: [{
                      type: "computer_use",
                      environment: "browser"
                  }]
              });
  ```

  {% /tab %}

  {% tab label="Java" %}
  ```java
  import com.google.genai.Client;
  import com.google.genai.gaos.models.interactions.ComputerUse;
  import com.google.genai.gaos.models.interactions.CreateModelInteraction;
  import com.google.genai.gaos.models.interactions.EnvironmentEnum;
  import com.google.genai.gaos.models.interactions.Interaction;
  import com.google.genai.gaos.models.interactions.InteractionsInput;
  import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
  import java.util.Arrays;
  
  Client client = new Client();
  
  String systemInstruction =
      "## **RULE 1: Seek User Confirmation (USER_CONFIRMATION)**\n\n"
          + "This is your first and most important check. If the next required action falls "
          + "into any of the following categories, you MUST stop immediately, and seek the "
          + "user's explicit permission.\n\n"
          + "## **RULE 2: Default Behavior (ACTUATE)**\n\n"
          + "If an action does **NOT** fall under the conditions for `USER_CONFIRMATION`, "
          + "your default behavior is to **Actuate**.";
  
  CreateModelInteraction params =
      CreateModelInteraction.builder()
          .model("gemini-4-hydrogen")
          .systemInstruction(systemInstruction)
          .input(InteractionsInput.of("Prepare a draft but do not send."))
          .tools(
              Arrays.asList(
                  ComputerUse.builder().environment(EnvironmentEnum.BROWSER).build()))
          .build();
  
  Interaction interaction =
      client.interactions.create(CreateInteractionRequestBody.of(params)).interaction().get();
  ```

  {% /tab %}

  {% tab label="Go" %}

## 4. Interactions Schema (Schema: Interaction)
--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1.md#gemini-api-openapi-document-v1/schema-imageresponseformat (Chunk 64 of 124) (Context: -1) ---
## Schema: ImageResponseFormat

Configuration for image output format.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `aspect_ratio` | string | no | The aspect ratio for the image output. |
| `delivery` | string | no | The delivery mode for the image output. |
| `image_size` | string | no | The size of the image output. |
| `mime_type` | string | no | The MIME type of the image output. |
| `type` | object | yes |  |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1.md#gemini-api-openapi-document-v1/schema-interaction (Chunk 65 of 124) (Target) ---
## Schema: Interaction

The Interaction resource.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `agent` | AgentOption | no | The name of the `Agent` used for generating the interaction. |
| `agent_config` | DynamicAgentConfig | no | Configuration parameters for the agent interaction. |
| `background` | boolean | no | Input only. Whether to run the model interaction in the background. |
| `continuation_token` | string (byte) | no | Opaque token to resume a long decode. Output: set when status is REQUIRES_CONTINUATION and decoding can be resumed. Input: pass the latest token back unchanged in CreateInteraction to continue decoding. |
| `created` | string | yes | Required. Output only. The time at which the response was created in ISO 8601 format (YYYY-MM-DDThh:mm:ssZ). |
| `errors` | array of Error | no | Output only. Diagnostic faults / platform errors recorded on the interaction. |
| `generation_config` | GenerationConfig | no | Input only. Configuration parameters for the model interaction. |
| `id` | string | yes | Required. Output only. A unique identifier for the interaction completion. |
| `input` | InteractionsInput | no |  |
| `max_total_tokens` | string (int64) | no | Max total tokens for the agent run. |
| `model` | ModelOption | no | The name of the `Model` used for generating the interaction. |
| `previous_interaction_id` | string | no | The ID of the previous interaction, if any. |
| `response_format` | ResponseFormat or array of ResponseFormat | no | Enforces that the generated response is a JSON object that complies with the JSON schema specified in this field. |
| `safety_settings` | array of SafetySetting | no | Safety settings for the interaction. |
| `service_tier` | ServiceTier | no | The service tier for the interaction. |
| `status` | string | yes | Required. Output only. The status of the interaction. |
| `steps` | array of Step | yes | Required. Output only. The steps that make up the interaction, when included in the response. |
| `store` | boolean | no | Input only. Whether to store the response and request for later retrieval. |
| `stream` | boolean | no | Input only. Whether the interaction will be streamed. |
| `system_instruction` | string | no | System instruction for the interaction. |
| `tools` | array of Tool | no | A list of tool declarations the model may call during interaction. |
| `updated` | string | yes | Required. Output only. The time at which the response was last updated in ISO 8601 format (YYYY-MM-DDThh:mm:ssZ). |
| `usage` | Usage | no | Output only. Statistics on the interaction request's token usage. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1.md#gemini-api-openapi-document-v1/schema-interactioncompletedevent (Chunk 66 of 124) (Context: +1) ---
## Schema: InteractionCompletedEvent

Signals that the Interaction completed. Sent when the Interaction receives Complete/Cancel or naturally terminates. No more input can be sent to the Interaction after this.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `event_id` | string | no | The event_id token to be used to resume the interaction stream, from this event. |
| `event_type` | object | yes |  |
| `interaction` | InteractionSseEventInteraction | yes | Required. Partial completed interaction resource emitted at the end of the stream. |

## 4. Interactions Schema (Schema: Interaction)
--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-injectionlocation (Chunk 137 of 246) (Context: -1) ---
## Schema: InjectionLocation

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-interaction (Chunk 138 of 246) (Target) ---
## Schema: Interaction

The Interaction resource.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `agent` | AgentOption | no | The name of the `Agent` used for generating the interaction. |
| `agent_config` | AntigravityAgentConfig or DeepResearchAgentConfig or DynamicAgentConfig | no | Configuration parameters for the agent interaction. |
| `background` | boolean | no | Input only. Whether to run the model interaction in the background. |
| `continuation_token` | string (byte) | no | Opaque token to resume a long decode. Output: set when status is REQUIRES_CONTINUATION and decoding can be resumed. Input: pass the latest token back unchanged in CreateInteraction to continue decoding. |
| `created` | string | yes | Required. Output only. The time at which the response was created in ISO 8601 format (YYYY-MM-DDThh:mm:ssZ). |
| `environment` | EnvironmentConfig or string | no | The environment configuration for the interaction. Can be an object specifying remote environment sources or a string referencing an existing environment ID. |
| `environment_id` | string | no | Output only. The environment ID for the interaction. Only populated if environment config is set in the request. |
| `errors` | array of Error | no | Output only. Diagnostic faults / platform errors recorded on the interaction. |
| `generation_config` | GenerationConfig | no | Input only. Configuration parameters for the model interaction. |
| `id` | string | yes | Required. Output only. A unique identifier for the interaction completion. |
| `input` | InteractionsInput | no |  |
| `labels` | object | no | The labels with user-defined metadata for the request. Label keys and values can be no longer than 63 characters (Unicode codepoints) and can only contain lowercase letters, numeric characters, underscores, and dashes. International characters are allowed. Label values are optional. Label keys must start with a letter. |
| `max_total_tokens` | string (int64) | no | Max total tokens for the agent run. |
| `model` | ModelOption | no | The name of the `Model` used for generating the interaction. |
| `previous_interaction_id` | string | no | The ID of the previous interaction, if any. |
| `response_format` | ResponseFormat or array of ResponseFormat | no | Enforces that the generated response is a JSON object that complies with the JSON schema specified in this field. |
| `response_mime_type` | string | no | The mime type of the response. This is required if response_format is set. |
| `response_modalities` | array of ResponseModality | no | The requested modalities of the response (TEXT, IMAGE, AUDIO). |
| `safety_settings` | array of SafetySetting | no | Safety settings for the interaction. |
| `service_tier` | ServiceTier | no | The service tier for the interaction. |
| `status` | string | yes | Required. Output only. The status of the interaction. |
| `steps` | array of Step | yes | Required. Output only. The steps that make up the interaction, when included in the response. |
| `store` | boolean | no | Input only. Whether to store the response and request for later retrieval. |
| `stream` | boolean | no | Input only. Whether the interaction will be streamed. |
| `system_instruction` | string | no | System instruction for the interaction. |
| `tools` | array of Tool | no | A list of tool declarations the model may call during interaction. |
| `updated` | string | yes | Required. Output only. The time at which the response was last updated in ISO 8601 format (YYYY-MM-DDThh:mm:ssZ). |
| `usage` | Usage | no | Output only. Statistics on the interaction request's token usage. |
| `webhook_config` | WebhookConfig | no | Optional. Webhook configuration for receiving notifications when the interaction completes. |

--- Chunk: gemini-api-schema/gemini-interactions-openapi-v1beta.md#gemini-api-openapi-document-v1beta/schema-interactioncompletedevent (Chunk 139 of 246) (Context: +1) ---
## Schema: InteractionCompletedEvent

Signals that the Interaction completed. Sent when the Interaction receives Complete/Cancel or naturally terminates. No more input can be sent to the Interaction after this.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `event_id` | string | no | The event_id token to be used to resume the interaction stream, from this event. |
| `event_type` | object | yes |  |
| `interaction` | InteractionSseEventInteraction | yes | Required. Partial completed interaction resource emitted at the end of the stream. |

## Guide: gemini-api-guides/decisions-api.md#_preamble
--- Chunk: gemini-api-guides/decisions-api.md#_preamble (Chunk 1 of 22) (Target) ---
> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md

# Decisions API

Generative models produce text for people to read. When your code needs a
judgment to branch on, generating and parsing text adds latency and brittle
parsing logic.

The Decisions API evaluates typed questions over text, PDFs, audio, images, and
video. It uses [Gemini Decision 1](/docs/models/gemini-decision-1) and returns
calibrated probabilities. It generates zero text tokens, so output token usage
is always 0. Your code can branch, sort, and route on the response directly.

--- Chunk: gemini-api-guides/decisions-api.md#decisions-api/how-it-works-idhow-it-works (Chunk 2 of 22) (Context: +1) ---
## How it works  {% id="how-it-works" %}

Each call sends [shared input](/docs/decisions-api#input) and a map of
questions, and returns one typed answer per question. Shared input can combine
text, JSON, [PDF documents](/docs/decisions-api#documents),
[audio](/docs/decisions-api#audio), [images](/docs/decisions-api#media), and
[video](/docs/decisions-api#video):

![](https://www.gstatic.com/cloud-cms/55bb56725305bef6dd99ace3e16515c1.png)

Every question uses one of three [question types](/docs/decisions-api#question-types):

| Question type | Goal | Returns |
| :--- | :--- | :--- |
| [Yes/no (`noul`)](/docs/decisions-api#noul) | Check whether a statement holds | `noul` (0.01 to 0.99), `confidence` |
| [Choice (`choice`)](/docs/decisions-api#choice) | Pick one option from a fixed list | `choice`, `probabilities`, `confidence` |
| [Score (`score`)](/docs/decisions-api#score) | Rate input against ordered rubric levels | `score`, `probabilities`, `legend`, `confidence` |

Keep three ideas in mind when building with Gemini Decision 1:

*   **Parallel, isolated scoring:** Every question runs against the shared input
    in one forward pass. Questions can't see each other, and latency stays
    nearly flat when you
    [ask multiple questions](/docs/decisions-api#multiple-questions).
*   **Value plus confidence:** The answer tells your code what action fits.
    [Confidence](/docs/decisions-api#confidence) tells your code whether to run
    it automatically or escalate.
*   **Atomic checks, composed in code:** Ask narrow, single-purpose questions.
    Combine the answers with ordinary `if` statements and weights in code (see
    [Best practices](/docs/decisions-api#best-practices)).

--- Chunk: gemini-api-guides/decisions-api.md#decisions-api/quickstart-idquickstart (Chunk 3 of 22) (Context: +2) ---
## Quickstart  {% id="quickstart" %}

Requires SDK 3.2 or later (`pip install -U google-genai` or
`npm install @google/genai@latest`). Pass a model, shared input, and a map of
questions. Each question requires a type ([`noul`](/docs/decisions-api#noul) for
yes/no) and instructions:

{% tabs %}
  {% tab filename="decisions.py" label="Python" %}
  ```python
  from google import genai
  
  client = genai.Client(http_options={"api_version": "v1beta"})
  
  result = client.decisions.create(
      model="gemini-decision-1",
      input="The blue mug I ordered on Monday arrived cracked on Wednesday.",
      questions={
          "is_damaged": {
              "type": "noul",
              "instructions": "Did the item arrive damaged?",
          },
      },
  )
  
  answer = result.answers["is_damaged"]
  print(f"P(yes)={answer.noul:.2f} confidence={answer.confidence:.2f}")
  ```

  {% /tab %}

  {% tab filename="decisions.mjs" label="JavaScript" %}
  ```javascript
  import { GoogleGenAI } from "@google/genai";
  
  const ai = new GoogleGenAI({ apiVersion: "v1beta" });
  
  const result = await ai.decisions.create({
    model: "gemini-decision-1",
    input: "The blue mug I ordered on Monday arrived cracked on Wednesday.",
    questions: {
      is_damaged: {
        type: "noul",
        instructions: "Did the item arrive damaged?",
      },
    },
  });
  
  const answer = result.answers?.is_damaged;
  if (answer?.type === "noul") {
    console.log(`P(yes)=${answer.noul} confidence=${answer.confidence}`);
  }
  ```

  {% /tab %}

  {% tab filename="decisions.sh" label="REST" %}
  ```bash
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/decisions" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{
      "model": "gemini-decision-1",
      "input": "The blue mug I ordered on Monday arrived cracked on Wednesday.",
      "questions": {
        "is_damaged": {
          "type": "noul",
          "instructions": "Did the item arrive damaged?"
        }
      }
    }'
  ```

  {% /tab %}

{% /tabs %}

The API returns calibrated probabilities and token usage:

```json
{
  "answers": {
    "is_damaged": { "type": "noul", "noul": 0.99, "confidence": 0.99 }
  },
  "usage": {
    "total_input_tokens": 100,
    "input_tokens_by_modality": [{ "modality": "text", "tokens": 100 }],
    "total_output_tokens": 0,
    "total_tokens": 100
  }
}
```

--- Chunk: gemini-api-guides/decisions-api.md#decisions-api/question-types-idquestion-types (Chunk 4 of 22) (Context: +3) ---
## Question types  {% id="question-types" %}

## Guide: gemini-api-guides/structured-output.md#_preamble
--- Chunk: gemini-api-guides/structured-output.md#_preamble (Chunk 1 of 16) (Target) ---
> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md

# Structured outputs

You can configure Gemini models to generate responses that adhere to a provided
JSON Schema. This ensures predictable, type-safe results and simplifies
extracting structured data from unstructured text.

Using structured outputs is ideal for:

* **Data extraction:** Pull specific information like names and dates from text.
* **Structured classification:** Classify text into predefined categories.
* **Agentic workflows:** Generate structured inputs for tools or APIs.

In addition to supporting JSON Schema in the REST API, the Google GenAI SDKs
allow defining schemas using
[Pydantic](https://docs.pydantic.dev/latest/) (Python) and
[Zod](https://zod.dev/) (JavaScript).

{% callout type="note" %}
  If you need yes/no probabilities, single-select choices, or rubric scores with
  calibrated confidence and zero output tokens, use the
  [Gemini Decision 1](/docs/models/gemini-decision-1) model with the
  [Decisions API](/docs/decisions-api).

{% /callout %}

--- Chunk: gemini-api-guides/structured-output.md#structured-outputs/structured-output-examples-idstructured-output-examples (Chunk 2 of 16) (Context: +1) ---
## Structured output examples  {% id="structured-output-examples" %}

--- Chunk: gemini-api-guides/structured-output.md#structured-outputs/structured-output-examples-idstructured-output-examples/recipe-extractor-idrecipe (Chunk 3 of 16) (Context: +2) ---
### Recipe Extractor  {% id="recipe" %}

This example demonstrates how to extract structured data from text using basic
JSON Schema types like `object`, `array`, `string`, and `integer`.

{% tabs %}
  {% tab label="Python" %}
  ```python
  from google import genai
  from pydantic import BaseModel, Field
  from typing import List, Optional
  
  class Ingredient(BaseModel):
      name: str = Field(description="Name of the ingredient.")
      quantity: str = Field(description="Quantity of the ingredient, including units.")
  
  class Recipe(BaseModel):
      recipe_name: str = Field(description="The name of the recipe.")
      prep_time_minutes: Optional[int] = Field(description="Optional time in minutes to prepare the recipe.")
      ingredients: List[Ingredient]
      instructions: List[str]
  
  client = genai.Client()
  
  prompt = """
  Please extract the recipe from the following text.
  The user wants to make delicious chocolate chip cookies.
  They need 2 and 1/4 cups of all-purpose flour, 1 teaspoon of baking soda,
  1 teaspoon of salt, 1 cup of unsalted butter (softened), 3/4 cup of granulated sugar,
  3/4 cup of packed brown sugar, 1 teaspoon of vanilla extract, and 2 large eggs.
  For the best part, they'll need 2 cups of semisweet chocolate chips.
  First, preheat the oven to 375°F (190°C). Then, in a small bowl, whisk together the flour,
  baking soda, and salt. In a large bowl, cream together the butter, granulated sugar, and brown sugar
  until light and fluffy. Beat in the vanilla and eggs, one at a time. Gradually beat in the dry
  ingredients until just combined. Finally, stir in the chocolate chips. Drop by rounded tablespoons
  onto ungreased baking sheets and bake for 9 to 11 minutes.
  """
  
  interaction = client.interactions.create(
      model="gemini-4-hydrogen",
      input=prompt,
      response_format={
          "type": "text",
          "mime_type": "application/json",
          "schema": Recipe.model_json_schema()
      },
  )
  
  recipe = Recipe.model_validate_json(interaction.output_text)
  print(recipe)
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import { GoogleGenAI } from "@google/genai";
  import * as z from "zod";
  
  const recipeJsonSchema = {
    type: "object",
    properties: {
      recipe_name: {
        type: "string",
        description: "The name of the recipe."
      },
      prep_time_minutes: {
          type: "integer",
          description: "Optional time in minutes to prepare the recipe."
      },
      ingredients: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Name of the ingredient."},
            quantity: { type: "string", description: "Quantity of the ingredient, including units."}
          },
          required: ["name", "quantity"]
        }
      },
      instructions: {
        type: "array",
        items: { type: "string" }
      }
    },
    required: ["recipe_name", "ingredients", "instructions"]
  };
  
  const recipeSchema = z.fromJSONSchema(recipeJsonSchema);
  
  const client = new GoogleGenAI({});
  
  const prompt = `
  Please extract the recipe from the following text.
  The user wants to make delicious chocolate chip cookies.
  They need 2 and 1/4 cups of all-purpose flour, 1 teaspoon of baking soda,
  1 teaspoon of salt, 1 cup of unsalted butter (softened), 3/4 cup of granulated sugar,
  3/4 cup of packed brown sugar, 1 teaspoon of vanilla extract, and 2 large eggs.
  For the best part, they'll need 2 cups of semisweet chocolate chips.
  First, preheat the oven to 375°F (190°C). Then, in a small bowl, whisk together the flour,
  baking soda, and salt. In a large bowl, cream together the butter, granulated sugar, and brown sugar
  until light and fluffy. Beat in the vanilla and eggs, one at a time. Gradually beat in the dry
  ingredients until just combined. Finally, stir in the chocolate chips. Drop by rounded tablespoons
  onto ungreased baking sheets and bake for 9 to 11 minutes.
  `;
  
  const interaction = await client.interactions.create({
    model: "gemini-4-hydrogen",
    input: prompt,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: recipeJsonSchema
    },
  });
  
  const recipe = recipeSchema.parse(JSON.parse(interaction.output_text));
  console.log(recipe);
  ```

  {% /tab %}

  {% tab label="Java" %}

--- Chunk: gemini-api-guides/structured-output.md#structured-outputs/structured-output-examples-idstructured-output-examples/recipe-extractor-idrecipe-part-2 (Chunk 4 of 16) (Context: +3) ---
```java
  import com.google.genai.Client;
  import com.google.genai.gaos.models.interactions.CreateModelInteraction;
  import com.google.genai.gaos.models.interactions.CreateModelInteractionResponseFormat;
  import com.google.genai.gaos.models.interactions.Interaction;
  import com.google.genai.gaos.models.interactions.InteractionsInput;
  import com.google.genai.gaos.models.interactions.Model;
  import com.google.genai.gaos.models.interactions.ResponseFormat;
  import com.google.genai.gaos.models.interactions.TextResponseFormat;
  import com.google.genai.gaos.models.interactions.TextResponseFormatMimeType;
  import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
  import java.util.Arrays;
  import java.util.HashMap;
  import java.util.Map;
  
  Client client = new Client();
  
  Map<String, Object> ingredientProps = new HashMap<>();
  Map<String, Object> nameProp = new HashMap<>();
  nameProp.put("type", "string");
  nameProp.put("description", "Name of the ingredient.");
  ingredientProps.put("name", nameProp);
  
  Map<String, Object> quantityProp = new HashMap<>();
  quantityProp.put("type", "string");
  quantityProp.put("description", "Quantity of the ingredient, including units.");
  ingredientProps.put("quantity", quantityProp);
  
  Map<String, Object> ingredientItemSchema = new HashMap<>();
  ingredientItemSchema.put("type", "object");
  ingredientItemSchema.put("properties", ingredientProps);
  ingredientItemSchema.put("required", Arrays.asList("name", "quantity"));
  
  Map<String, Object> properties = new HashMap<>();
  
  Map<String, Object> recipeNameProp = new HashMap<>();
  recipeNameProp.put("type", "string");
  recipeNameProp.put("description", "The name of the recipe.");
  properties.put("recipe_name", recipeNameProp);
  
  Map<String, Object> prepTimeProp = new HashMap<>();
  prepTimeProp.put("type", "integer");
  prepTimeProp.put("description", "Optional time in minutes to prepare the recipe.");
  properties.put("prep_time_minutes", prepTimeProp);
  
  Map<String, Object> ingredientsProp = new HashMap<>();
  ingredientsProp.put("type", "array");
  ingredientsProp.put("items", ingredientItemSchema);
  properties.put("ingredients", ingredientsProp);
  
  Map<String, Object> instructionsProp = new HashMap<>();
  instructionsProp.put("type", "array");
  Map<String, Object> stringItem = new HashMap<>();
  stringItem.put("type", "string");
  instructionsProp.put("items", stringItem);
  properties.put("instructions", instructionsProp);
  
  Map<String, Object> recipeJsonSchema = new HashMap<>();
  recipeJsonSchema.put("type", "object");
  recipeJsonSchema.put("properties", properties);
  recipeJsonSchema.put("required", Arrays.asList("recipe_name", "ingredients", "instructions"));
  
  String prompt =
      "Please extract the recipe from the following text.\n"
          + "The user wants to make delicious chocolate chip cookies.\n"
          + "They need 2 and 1/4 cups of all-purpose flour, 1 teaspoon of baking soda,\n"
          + "1 teaspoon of salt, 1 cup of unsalted butter (softened), 3/4 cup of granulated sugar,\n"
          + "3/4 cup of packed brown sugar, 1 teaspoon of vanilla extract, and 2 large eggs.\n"
          + "For the best part, they'll need 2 cups of semisweet chocolate chips.\n"
          + "First, preheat the oven to 375°F (190°C). Then, in a small bowl, whisk together the flour,\n"
          + "baking soda, and salt. In a large bowl, cream together the butter, granulated sugar, and brown sugar\n"
          + "until light and fluffy. Beat in the vanilla and eggs, one at a time. Gradually beat in the dry\n"
          + "ingredients until just combined. Finally, stir in the chocolate chips. Drop by rounded tablespoons\n"
          + "onto ungreased baking sheets and bake for 9 to 11 minutes.";
  
  CreateModelInteractionResponseFormat format =
      CreateModelInteractionResponseFormat.of(
          ResponseFormat.of(
              TextResponseFormat.builder()
                  .mimeType(TextResponseFormatMimeType.APPLICATION_JSON)
                  .schema(recipeJsonSchema)
                  .build()));
  
  CreateModelInteraction params =
      CreateModelInteraction.builder()
          .model(Model.of("gemini-4-hydrogen"))
          .input(InteractionsInput.of(prompt))
          .responseFormat(format)
          .build();
  
  Interaction interaction =
      client.interactions.create(CreateInteractionRequestBody.of(params)).interaction().get();
  
  System.out.println(interaction.outputText().orElse(""));
  ```

  {% /tab %}

  {% tab label="Go" %}

## Guide: gemini-api-guides/interactions-overview.md#_preamble
--- Chunk: gemini-api-guides/interactions-overview.md#_preamble (Chunk 1 of 13) (Target) ---
> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md

# Interactions API

The Interactions API is our new interface and the most straightforward way to
build with Gemini models and agents. As of June 2026, it is Generally Available
and the recommended interface for all new projects.

While it is now considered legacy, the original
[`generateContent`](/docs/text-generation?generate-content=true) API remains fully
supported.

--- Chunk: gemini-api-guides/interactions-overview.md#interactions-api/why-use-the-interactions-api-idwhy-interactions (Chunk 2 of 13) (Context: +1) ---
## Why use the Interactions API?  {% id="why-interactions" %}

*   **New capabilities out of the box**: Optional server-side conversation state
    using `previous_interaction_id`, observable execution steps for debugging
    and UI rendering, and background execution for long-running tasks using
    `background=true`.

*   **Lower cost with higher cache hit rates**: Server-side state management
    enables more efficient context caching across turns, reducing token costs
    for multi-turn conversations.

*   **Built for frontier models and agents**: Purpose-built for thinking models,
    multi-step tool use, and complex reasoning flows — simplifying the process
    of building, debugging, and orchestrating agentic applications.

*   **Single API for models and agents**: One unified interface for calling
    Gemini models and agents directly such as Deep Research and custom managed
    agents — no separate endpoints or patterns to learn.

*   **Where new things launch**: Going forward, new models and capabilities
    beyond the core mainline family, along with new agentic capabilities and
    tools, will launch on the Interactions API.


By default, the Interactions API stores requests so you can leverage the
server-side state management features by using `previous_interaction_id`. You
can opt into stateless behavior by setting `store=false`. See the [data
retention](/docs/interactions-overview#data-storage-retention) section for
details.

--- Chunk: gemini-api-guides/interactions-overview.md#interactions-api/get-started-idget-started (Chunk 3 of 13) (Context: +2) ---
## Get started  {% id="get-started" %}

*   **Set up your coding agent**: Connect to the **Gemini Docs MCP** and install
    the `gemini-api-dev` skill to give your assistant direct access to the
    latest developer docs and best practices. [Set up your coding agent
    →](/docs/coding-agents)

*   **Migrate from `generateContent`**: If you have an existing integration,
    follow the [Migration Guide](/docs/migrate-to-interactions) to transition to
    the Interactions API.

*   **Get started**: Get started in the [Interactions API Get started
    guide](/docs/get-started).


### Feature Guides  {% id="feature-guides" %}

Explore the specific capabilities of the Interactions API through these guides.
You can use the toggle on these pages to switch between generateContent and
Interactions API:

*   [Text generation](/docs/text-generation)
*   [Image generation](/docs/image-generation)
*   [Image understanding](/docs/image-understanding)
*   [Audio understanding](/docs/audio)
*   [Video understanding](/docs/video-understanding)
*   [Document processing](/docs/document-processing)
*   [Function calling](/docs/function-calling)
*   [Structured output](/docs/structured-output)
*   [Deep Research agent](/docs/deep-research)
*   [Flex inference](/docs/flex-inference)
*   [Priority inference](/docs/priority-inference)

--- Chunk: gemini-api-guides/interactions-overview.md#interactions-api/how-the-interactions-api-works-idhow-it-works (Chunk 4 of 13) (Context: +3) ---
## How the Interactions API works  {% id="how-it-works" %}

The Interactions API centers around a core resource: the
[**`Interaction`**](/api-reference/interactions-api#Resource:Interaction).
An `Interaction` represents a complete turn in a conversation or task. It acts
as a session record, containing the entire history of an interaction as a
chronological sequence of **execution steps**. These steps include model
thoughts, server-side or client-side tool calls and results (like
`function_call` and `function_result`), and the final `model_output`. The stored
resource (retrieved via `interactions.get`) also includes `user_input` steps for
full context, though the `interactions.create` response only returns
model-generated steps.

When you make a call to
[`interactions.create`](/api-reference/interactions-api/create-interaction),
you are creating a new `Interaction` resource:

{% tabs %}
  {% tab label="Python" %}
  ```python
  from google import genai
  
  client = genai.Client()
  
  interaction = client.interactions.create(
      model="gemini-4-hydrogen",
      input="Tell me a short story about a time-traveling lighthouse."
  )
  
  print(interaction.output_text)
  ```

  {% /tab %}

  {% tab label="JavaScript" %}
  ```javascript
  import { GoogleGenAI } from "@google/genai";
  
  const client = new GoogleGenAI();
  
  const interaction = await client.interactions.create({
    model: "gemini-4-hydrogen",
    input: "Tell me a short story about a time-traveling lighthouse.",
  });
  
  console.log(interaction.output_text);
  ```

  {% /tab %}

  {% tab label="Java" %}
  ```java
  import com.google.genai.Client;
  import com.google.genai.gaos.models.interactions.CreateModelInteraction;
  import com.google.genai.gaos.models.interactions.Interaction;
  import com.google.genai.gaos.models.interactions.InteractionsInput;
  import com.google.genai.gaos.models.interactions.Model;
  import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
  
  Client client = new Client();
  
  CreateModelInteraction params =
      CreateModelInteraction.builder()
          .model(Model.of("gemini-4-hydrogen"))
          .input(InteractionsInput.of("Tell me a short story about a time-traveling lighthouse."))
          .build();
  
  Interaction interaction =
      client.interactions.create(CreateInteractionRequestBody.of(params)).interaction().get();
  
  System.out.println(interaction.outputText().orElse(""));
  ```

  {% /tab %}

  {% tab label="Go" %}
  ```go
  package main
  
  import (
      "context"
      "fmt"
      "log"
  
      "google.golang.org/genai"
      "google.golang.org/genai/interactions/models/interactions"
      "google.golang.org/genai/interactions/models/operations"
  )
  
  func main() {
      ctx := context.Background()
      client, err := genai.NewClient(ctx, nil)
      if err != nil {
          log.Fatal(err)
      }
  
      res, err := client.Interactions.Create(ctx, operations.CreateInteractionRequest{
          Body: operations.NewCreateInteractionRequestBody(interactions.CreateModelInteraction{
              Model: interactions.Model("gemini-4-hydrogen"),
              Input: interactions.NewInteractionsInput("Tell me a short story about a time-traveling lighthouse."),
          }),
      })
      if err != nil {
          log.Fatal(err)
      }
      if res.Interaction.OutputText != nil {
          fmt.Println(*res.Interaction.OutputText)
      }
  }
  ```

  {% /tab %}

  {% tab label="REST" %}
  ```bash
  curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
    -H "Content-Type: application/json" \
    -H "x-goog-api-key: $GEMINI_API_KEY" \
    -d '{
      "model": "gemini-4-hydrogen",
      "input": "Tell me a short story about a time-traveling lighthouse."
    }'
  ```

  {% /tab %}

  {% tab label="CLI" %}
  ```bash
  gemini-api generate "Tell me a short story about a time-traveling lighthouse."
  ```

  {% /tab %}

{% /tabs %}
