import { get, post, route } from 'remix/routes';

export const routes = route({
  home: get('/'),
  invite: {
    // An invite link is this page with the code in the fragment: /invite#<code>.
    show: get('/invite'),
    redeem: post('/invite'),
    leave: post('/invite/leave'),
  },
  playlist: {
    // What the browser shows Apple to make requests as this app. It names no visitor.
    developerToken: get('/playlist/developer-token'),
    // The two requests the server makes on the owner's Anthropic key, for a visitor with an invite.
    generate: post('/playlist/generate'),
    replaceSong: post('/playlist/replace-song'),
  },
});
