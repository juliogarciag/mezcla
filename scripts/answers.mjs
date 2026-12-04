/** What the stubs answer in Anthropic's place, on the server and in the browser. */

/**
 * A Messages API answer to the app's request. `source` goes into every name, so a check can tell
 * which stub answered: the server's ("Owner") or the browser's ("OwnKey").
 */
export function buildAnswer(body, source) {
  const prompt = body.messages[0].content;
  const isReplacement = prompt.includes('rejected this song');
  const answer = isReplacement
    ? { song: { artist: `${source} Replacement Artist`, title: `${source} Replacement Song` } }
    : buildPlaylist(Number(/exactly (\d+) specific/.exec(prompt)[1]), source);
  return {
    id: 'msg_stub',
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: [{ type: 'text', text: JSON.stringify(answer) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 100 },
  };
}

function buildPlaylist(songCount, source) {
  return {
    name: `${source} Verification Mix`,
    description: `${songCount} songs picked by the ${source} stub.`,
    songs: Array.from({ length: songCount }, (_, index) => ({
      artist: `${source} Artist ${index + 1}`,
      title: `${source} Song ${index + 1}`,
    })),
  };
}
