"""The LLM: one request to OpenAI, answered with JSON in a shape that the caller sets.

Changing the provider of the LLM means changing this module and the API key.
"""

import json

import httpx

RESPONSES_URL = "https://api.openai.com/v1/responses"
MODEL = "gpt-6.1-terra"


class LLMError(Exception):
    """fuelr could not get an answer from the LLM.

    E.g. no OpenAI API key is configured, OpenAI refused or failed a request, or
    fuelr cannot read the answer. The message is written for the person running
    fuelr.
    """


def ask_model(
    http: httpx.Client,
    api_key: str,
    instructions: str,
    input_text: str,
    answer_schema: dict,
) -> dict:
    """Sends the instructions and the input to the model and returns the answer.

    The answer is a JSON object that matches `answer_schema`, which is a JSON
    Schema.
    """
    body = {
        "model": MODEL,
        "reasoning": {"effort": "low"},
        "instructions": instructions,
        "input": input_text,
        # With `strict` set, OpenAI returns only JSON that matches the schema.
        "text": {
            "format": {
                "type": "json_schema",
                "name": "answer",
                "strict": True,
                "schema": answer_schema,
            }
        },
        # By default, OpenAI stores every response so that the response can be
        # retrieved later. fuelr never retrieves a response, so fuelr turns this
        # storage off.
        "store": False,
    }
    try:
        response = http.post(
            RESPONSES_URL,
            json=body,
            headers={"Authorization": f"Bearer {api_key}"},
            # The model can take longer to answer than the 30 seconds that fuelr
            # waits for Feedr, so fuelr waits up to 120 seconds for the model.
            timeout=120,
        )
    except httpx.HTTPError as error:
        raise LLMError(
            "Could not reach OpenAI. Check your connection and try again."
        ) from error
    payload = _json(response)
    if response.status_code != 200:
        error = (payload or {}).get("error")
        message = error.get("message") if isinstance(error, dict) else None
        reason = message or f"HTTP {response.status_code}"
        if response.status_code == 401:
            raise LLMError(
                f"OpenAI did not accept the configured API key: {reason}\n"
                "The README's install steps explain how to replace the key."
            )
        raise LLMError(f"OpenAI returned an error: {reason}")
    return _read_answer(payload or {})


def _read_answer(payload: dict) -> dict:
    """Reads the JSON object that the model wrote out of the response from OpenAI."""
    text = ""
    for output_item in payload.get("output") or []:
        # The output also holds the reasoning of the model. Only an output item
        # of the type "message" holds the answer.
        if output_item.get("type") != "message":
            continue
        for part in output_item.get("content") or []:
            if part.get("type") == "output_text":
                text += part.get("text", "")
    # The text is not a JSON object when the model refused to answer or stopped
    # before the answer was complete, e.g. because the answer reached OpenAI's
    # limit on the length of an answer.
    try:
        answer = json.loads(text)
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        raise LLMError("fuelr could not read the response sent by OpenAI.")
    return answer


def _json(response: httpx.Response) -> dict | None:
    try:
        payload = response.json()
    except ValueError:
        return None
    return payload if isinstance(payload, dict) else None
