import { get, post, route } from 'remix/routes';

export const routes = route({
  home: get('/'),
  sessionCount: post('/session-count'),
});
