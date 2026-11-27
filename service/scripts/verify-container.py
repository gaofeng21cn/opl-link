"""Exercise the real image without cloud access, public ports or credentials."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

root = Path(__file__).resolve().parents[1]
image = os.environ.get('OPL_LINK_TEST_IMAGE') or 'opl-link-container-test:' + uuid.uuid4().hex[:12]
owned_image = 'OPL_LINK_TEST_IMAGE' not in os.environ
containers = []


def run(*args, timeout=120):
    result = subprocess.run(args, cwd=root, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed ({result.returncode}):\n' + result.stdout[-5000:])
    return result.stdout.strip()


def wait_health(container):
    for _ in range(60):
        result = subprocess.run(['docker', 'exec', container, 'node', 'dist/container-health.mjs'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            return
        if run('docker', 'inspect', '-f', '{{.State.Running}}', container) != 'true':
            raise RuntimeError('Container exited before joint readiness: ' + run('docker', 'logs', container))
        time.sleep(.2)
    raise RuntimeError('Joint container health timed out')


try:
    if owned_image:
        run('docker', 'build', '--build-arg', 'SOURCE_SHA=' + run('git', 'rev-parse', 'HEAD'), '-t', image, '.', timeout=600)
    with tempfile.TemporaryDirectory(prefix='opl-link-container-') as directory:
        task = Path(directory)
        task.chmod(0o755)
        key = 'isolated-container-test-rest-secret-of-32-bytes'
        (task / 'relay-secret').write_text('isolated-container-test-relay-secret-of-32-bytes')
        (task / 'rest-secret').write_text(key)
        # Loopback peers are allowed only inside this isolated, unpublished test
        # container, so upstream uclient can prove authenticated relayed traffic.
        (task / 'turnserver.conf').write_text(f'''listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port=3478
min-port=49160
max-port=49191
realm=fixture.invalid
use-auth-secret
static-auth-secret={key}
no-tls
no-stun
no-tcp-relay
allow-loopback-peers
''')
        for file in task.iterdir():
            file.chmod(0o444)
        for turn in [False, True]:
            name = 'opl-link-container-' + uuid.uuid4().hex[:12]
            containers.append(name)
            args = ['docker', 'run', '-d', '--name', name, '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
                    '--tmpfs', '/tmp:rw,nosuid,nodev,uid=1000,gid=1000,mode=700',
                    '--tmpfs', '/data:rw,nosuid,nodev,uid=1000,gid=1000,mode=700',
                    '--mount', f'type=bind,source={task},target=/run/test,readonly',
                    '-e', 'OPL_LINK_SERVER_SECRET_FILE=/run/test/relay-secret']
            if turn:
                args += ['-e', 'OPL_LINK_TURN_CONFIG_FILE=/run/test/turnserver.conf',
                         '-e', 'OPL_LINK_TURN_SECRET_FILE=/run/test/rest-secret',
                         '-e', 'OPL_LINK_TURN_URLS=turn:fixture.invalid:3478?transport=udp']
            run(*args, image)
            wait_health(name)
            ready = run('docker', 'exec', name, 'node', '-e', "fetch('http://127.0.0.1:8788/readyz').then(async r=>{if(r.status!==200||JSON.stringify(await r.json())!=='{\"status\":\"ok\"}')process.exit(1)}).catch(()=>process.exit(1))")
            assert ready == '', ready
            data_mode = run('docker', 'exec', name, 'node', '-e', "const f=require('fs');const s=f.statSync('/data');if(s.uid!==1000||s.gid!==1000||(s.mode&0o777)!==0o700)process.exit(1)")
            assert data_mode == '', data_mode
            security = run('docker', 'exec', name, 'node', '-e', "const f=require('fs');for(const p of f.readdirSync('/proc').filter(x=>/^\\d+$/.test(x))){try{const s=f.readFileSync('/proc/'+p+'/status','utf8');if(/^Name:\\s+(node|turnserver)$/m.test(s)&&(!/^Uid:\\s+1000\\s+1000/m.test(s)||!/^CapEff:\\s+0+$/m.test(s)||!/^NoNewPrivs:\\s+1$/m.test(s)))process.exitCode=1}catch{}}")
            if turn:
                for transport in [[], ['-t']]:
                    traffic = run('docker', 'exec', name, 'turnutils_uclient', *transport, '-c', '-y', '-n', '3', '-m', '1', '-W', key, '127.0.0.1', timeout=40)
                    if 'tot_recv_msgs=6' not in traffic or 'Total lost packets 0 ' not in traffic:
                        raise RuntimeError('Authenticated TURN traffic did not complete: ' + traffic[-3000:])
                # Killing the actual upstream daemon must fail the whole image.
                run('docker', 'exec', name, 'node', '-e', "const f=require('fs');for(const p of f.readdirSync('/proc').filter(x=>/^\\d+$/.test(x))){try{if(f.readFileSync('/proc/'+p+'/comm','utf8').trim()==='turnserver')process.kill(+p,'SIGKILL')}catch{}}")
                result = run('docker', 'wait', name, timeout=20)
                assert result == '1', result
            else:
                run('docker', 'stop', '-t', '12', name, timeout=20)
                assert run('docker', 'inspect', '-f', '{{.State.ExitCode}}', name) == '0'
        print(json.dumps({'relay_only': True, 'bundled_turn': True, 'authenticated_turn_traffic': True,
                          'readyz': True, 'data_uid_1000_mode_0700': True,
                          'uid_1000_no_capabilities': True, 'graceful_shutdown': True, 'child_failure_fails_container': True}))
finally:
    for container in containers:
        subprocess.run(['docker', 'rm', '-f', container], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if owned_image:
        subprocess.run(['docker', 'image', 'rm', image], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
