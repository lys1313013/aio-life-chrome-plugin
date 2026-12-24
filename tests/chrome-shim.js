/* Browser shim only loaded by tests/harness.js; never referenced by extension manifest. */
const params = new URL(location.href).searchParams;
const fixture = new URLSearchParams({kind: params.get('fixture') || 'purchase', assetKind: params.get('assetKind') || 'device'});
let taken = false;
window.chrome = {
  runtime: {sendMessage: async message => {
    if (message.type === 'CAPTURE_TAKE') {
      if (taken) return {success: false, error: '采集内容已读取，请重新采集'};
      taken = true;
      const seed = await fetch(`/__capture/seed?${fixture}`).then(r => r.json());
      return {success: true, data: seed.state};
    }
    return (await fetch('/__capture/message', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(message)})).json();
  }},
  permissions: {request: async () => false, contains: async () => false}
};
