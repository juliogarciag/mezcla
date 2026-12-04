import { get, post, route } from 'remix/routes';

export const routes = route({
  home: get('/'),
  invite: {
    // An invite link is this page with the code in the fragment: /invite#<code>.
    show: get('/invite'),
    redeem: post('/invite'),
    leave: post('/invite/leave'),
  },
});
