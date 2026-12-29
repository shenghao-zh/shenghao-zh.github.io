// Reads the file made by make_assets.py: { scenes, statics, light, arrays: { name: typed array } }.
const TYPES = { f4: Float32Array, u4: Uint32Array, u2: Uint16Array, u1: Uint8Array };

export async function loadAssets(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  const buffer = await new Response(answer.body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  const textLength = new Uint32Array(buffer, 0, 1)[0];
  const assets = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, textLength)));
  for (const [name, [type, offset, count]] of Object.entries(assets.arrays))
    assets.arrays[name] = new TYPES[type](buffer, 4 + textLength + offset, count);
  return assets;
}

