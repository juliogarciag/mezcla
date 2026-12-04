/**
 * Stands where Anthropic's API is for the verification server (ANTHROPIC_BASE_URL). It records
 * what the Worker sends and answers like the Messages API with structured outputs.
 *   GET  /__requests  what was sent since the last reset
 *   POST /__reset     forgets them, and answers normally again
 *   POST /__fail      answers 400 from now on
 *   POST /__refuse    answers as a refusal by Claude from now on
 */
import { createServer } from 'node:http';

import { buildAnswer } from './answers.mjs';

const port = Number(process.env.STUB_PORT ?? 5319);
let requests = [];
let isFailing = false;
let isRefusing = false;

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const send = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (request.url === '/__requests') {
    return send(200, requests);
  }
  if (request.url === '/__reset') {
    requests = [];
    isFailing = false;
    isRefusing = false;
    return send(200, {});
  }
  if (request.url === '/__refuse') {
    isRefusing = true;
    return send(200, {});
  }
  if (request.url === '/__fail') {
    isFailing = true;
    return send(200, {});
  }
  const body = JSON.parse(text);
  requests.push({ url: request.url, headers: request.headers, body });
  if (isFailing) {
    return send(400, {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'The stub was told to fail.' },
    });
  }
  const answer = buildAnswer(body, 'Owner');
  return send(200, isRefusing ? { ...answer, stop_reason: 'refusal' } : answer);
}).listen(port, () => console.log(`anthropic stub on ${port}`));
