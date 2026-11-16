import { runContainer } from './container-runtime.js';

runContainer().then(code => { process.exitCode = code; }).catch(() => {
  console.error(JSON.stringify({ event: 'service_configuration_invalid' })); process.exitCode = 1;
});
