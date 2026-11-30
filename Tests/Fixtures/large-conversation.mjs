import { createServer } from 'node:http';

const schema = 'opl_link_studio_wire.v2';
const host = { id: 'conversation-fixture-host', name: 'OPL Link Test Mac' };
const device = { id: 'conversation-fixture-phone' };
const threads = [
  { id: 'large-fixture', title: '长对话测试', updatedAt: 3 },
  { id: 'unavailable-fixture', title: '读取失败测试', updatedAt: 2 },
  { id: 'small-fixture', title: '短对话测试', updatedAt: 1 },
];
const completedTurn = text => ({
  id: 'turn', status: 'completed',
  items: [{ id: 'message', type: 'userMessage', content: [{ type: 'text', text }] }],
});
const largeResponse = JSON.stringify({
  result: { ...threads[0], turns: [completedTurn('LARGE_CONVERSATION_BODY')], extra: { output: 'a'.repeat(38 * 1024 * 1024) } },
});
const smallResponse = JSON.stringify({ result: { ...threads[2], turns: [completedTurn('SMALL_CONVERSATION_BODY')] } });
const port = Number(process.env.OPL_LINK_LARGE_FIXTURE_PORT ?? 18817);

function sendJSON(response, data) {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(data);
}

createServer(async (request, response) => {
  switch (request.url) {
    case '/api/link/claim':
      return sendJSON(response, JSON.stringify({ schema, host, device, token: 'fixture-only-link-device-token' }));
    case '/api/link/bootstrap':
      return sendJSON(response, JSON.stringify({ schema, host, device, capabilities: ['readCodexModels'] }));
    case '/api/link/events': {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: {"method":"host/ready","params":{}}\n\n');
      const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 1000);
      response.once('close', () => clearInterval(heartbeat));
      return;
    }
  }
  let body = '';
  for await (const part of request) body += part;
  const input = JSON.parse(body || '{}');
  if (input.method === 'listThreads') {
    const archived = [{ id: 'archived-fixture', title: '归档测试', archived: true }];
    return sendJSON(response, JSON.stringify({ result: { data: input.payload.archived ? archived : threads } }));
  }
  if (input.method === 'readCodexModels') {
    const models = ['sol', 'astra'].map(id => ({
      id, displayName: id === 'astra' ? 'Astra' : 'Sol', isDefault: id === 'sol',
      defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'xhigh', 'ultra'],
    }));
    return sendJSON(response, JSON.stringify({ result: { data: models, defaultModel: 'astra', defaultReasoningEffort: 'xhigh' } }));
  }
  if (input.method === 'readThread') {
    if (input.payload.threadId === 'large-fixture') return sendJSON(response, largeResponse);
    if (input.payload.threadId === 'small-fixture') return sendJSON(response, smallResponse);
    return sendJSON(response, '{}');
  }
  sendJSON(response, '{"result":[]}');
}).listen(port, '127.0.0.1', () => console.log(`Link conversation fixture listening on port ${port}`));
