# eSignly n8n Node

This is the official community node for integrating [eSignly](https://esignly.com) with n8n. It lets you automate electronic signature requests, template-based signing flows, document downloads, and API key preflight checks inside n8n workflows.

## Installation

To install this node in your n8n instance:

1. Open your n8n instance.
2. Go to **Settings > Community Nodes**.
3. Select **Install**.
4. Enter `n8n-nodes-esignly` and click **Install**.

## Credentials

To use the eSignly node, configure an **eSignly Modern API** credential:

1. Obtain your API Key from your eSignly account dashboard (**Settings > API**).
2. In n8n, create a new **eSignly Modern API** credential.
3. Paste your **API Key**.
4. Select the **Environment**:
   - **Live Server (acc.esignly.com)** (`https://acc.esignly.com`)
5. Save and test the credential.

> **Note**: Keep your API key private. Credentials authenticate automatically via `Authorization: Bearer` and `X-Api-Key` headers and are tested against `GET /api/v1/api/templates`.

## Resources and Operations

The eSignly node implements three resources:

### 1. API Key
- **Preflight**: Send a preflight check (`POST /api/v1/api/preflight`) with a **Payload JSON** object (default `{}`) to verify API key access and request configuration.

### 2. Signing Request
- **Cancel**: Cancel an active signing request by **Assignment Key**.
- **Create (Raw)**: Upload a document (from binary data or a public URL), wait for server-side conversion, and create a new signing request with recipients and signature fields.
- **Create From Template**: Create a signing request from an existing eSignly template by selecting **Template Name or ID** and mapping **Signers by Role** (Name and Email for each template role). Optional **Additional Fields**: `Chain` (sequential signing), `Description`, `Idempotency Key`, and `Message`.
- **Delete**: Delete a signing request by **Assignment Key**.
- **Download Document**: Download the signed document by **Assignment Key** into the output item's `data` binary property.
- **Get API Signing Request**: Retrieve full signing request details by **Assignment Key**.
- **List API Signing Requests**: Retrieve all API signing requests.
- **Update Recipient Email**: Change a recipient's email address on a signing request using **Assignment Key**, **Old Email**, and **New Email**.

### 3. Template
- **Get API Template Details**: Retrieve details for a template by **Template Name or ID**.
- **List API Templates**: Retrieve all available templates.

## Providing Documents (`Signing Request -> Create (Raw)`)

When using **Signing Request -> Create (Raw)**, select how to supply the document via **Document Source** (maximum file size: **25 MB**):

1. **Binary Data (From Previous Node)** (default):
   - Place a node that outputs binary data before the eSignly node (for example, **Read/Write Files from Disk** or **HTTP Request** with *Response Format* set to *File*).
   - Set **Binary Property** to the name of the binary property containing the file (default: `data`).
2. **File URL**:
   - Set **Document Source** to **File URL**.
   - Provide a public `http://` or `https://` URL in **File URL**. Local and private network addresses are blocked for security.

Optional **Additional Fields** for **Create (Raw)**:
- **Idempotency Key**: Optional UUID to prevent duplicate signing requests (auto-generated if omitted).
- **Message**: Optional message displayed to signers.
- **Polling Timeout (Seconds)**: Maximum time to wait for document conversion before failing (default: `60`).

## Document Conversion Flow (`Create (Raw)`)

eSignly converts uploaded documents asynchronously before finalizing a signing request. **Signing Request -> Create (Raw)** handles this automatically in one execution:

1. **Upload**: Sends the document, metadata, recipients, and fields as `multipart/form-data` to `POST /api/v1/api/signing-requests` with an `Idempotency-Key` header.
2. **Poll**: Polls the returned conversion `status_url` every 5 seconds (up to **Polling Timeout (Seconds)**) until `document_conversion.status` is `success`.
3. **Finalize**: Submits a second `multipart/form-data` request to `POST /api/v1/api/signing-requests` referencing the returned `document_key`, and outputs the created signing request response.

## JSON Input Mode (`Create (Raw)`)

For **Signing Request -> Create (Raw)**, both **Recipient Input Mode** and **Field Input Mode** default to **UI**, or can be switched to **JSON** to pass arrays directly (or via n8n expressions).

### Recipients JSON Example
```json
[
  {
    "name": "John Doe",
    "email": "john.doe@example.com",
    "role": "Signer 1"
  }
]
```

### Fields JSON Example
Supported `type` values are `checkbox`, `date`, `dropdown`, `initials`, `radio`, `signature`, `stamp`, and `text`. `recipient_index` is 0-based and references the corresponding entry in `Recipients`.

```json
[
  {
    "type": "signature",
    "page": 1,
    "recipient_index": 0,
    "left": 100,
    "top": 200,
    "width": 150,
    "height": 50,
    "required": true,
    "label": "Client Signature"
  }
]
```

For `dropdown` and `radio` fields in **UI** mode, at least two options (**Option 1**, **Option 2**, and any **Additional Options**) are required.

Invalid JSON in **Payload JSON**, **Recipients JSON**, or **Fields JSON** raises a `NodeOperationError` with the parse error details.

## License

[MIT](LICENSE.md)
