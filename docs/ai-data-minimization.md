# Optional Local AI Recommender: Data Minimization Policy

The AI recommender is optional, off by default, and never runs automatically. LaunchForge AI works fully without it.

## What is sent

Only when you click **Get AI suggestions**, and only to a model running on your own computer (`http://localhost:11434`, Ollama):

- field names
- DBF field types
- field lengths
- decimal counts

## What is never sent

- records or any field values
- amounts or other monetary values
- file names or file contents
- row counts or field cardinality
- the monetary denomination or your mapping edits

The request is built from schema metadata only, and a guard rejects any payload with extra keys.

## What AI cannot change

Suggestions are untrusted and validated before use. They can only propose a name, target type and nullable flag. They are rejected if the name is invalid, too long or a case-insensitive duplicate, the type is unknown or outside the field's allowed set, or the field is unsupported. They cannot change the monetary denomination, integer minor-unit preservation, identifier classification, unsupported-field blocking, or the transformation note. You still review and confirm every mapping.

## Fallback and limits

If Ollama is not running, the model is not installed, the request takes longer than 5 seconds, or the response is invalid, the deterministic mapping stays and is labelled "Deterministic". Only validated suggestions are labelled "AI-assisted".

## Network policy

Production builds carry a Content Security Policy that limits `connect-src` to this origin and `localhost:11434` / `127.0.0.1:11434`, and blocks inline scripts and `eval`.

## Setup is manual

The app never installs Ollama or downloads a model. To try it yourself, install Ollama, pull a model (for example `ollama pull llama3.2`), then use the button. Until then the status shows "Model unavailable".
