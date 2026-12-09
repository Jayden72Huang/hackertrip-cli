import { open } from 'node:fs/promises';
import { runAccountApplication } from './device-auth.mjs';

async function readPatch(filename) {
  const file = await open(filename, 'r');
  try {
    const details = await file.stat();
    if (!details.isFile() || details.size > 16_000) throw new Error('草稿字段需要使用不超过 16 KB 的 JSON 文件。');
    const patch = JSON.parse(await file.readFile('utf8'));
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) {
      throw new Error('草稿字段必须是非空 JSON 对象。');
    }
    return patch;
  } finally {
    await file.close();
  }
}

export async function applicationsCommand(args) {
  const [subcommand = 'list', eventId, version, requestId, filename, ...rest] = args;
  let result;
  if (subcommand === 'list' && args.length <= 2) {
    result = await runAccountApplication('get_my_applications', eventId ? { eventId } : {});
  } else if (subcommand === 'workspace' && args.length === 1) {
    result = await runAccountApplication('get_my_workspace', {});
  } else if (subcommand === 'draft' && args.length === 2) {
    result = await runAccountApplication('get_application_draft', { eventId });
  } else if (subcommand === 'save' && filename && rest.length === 0) {
    if (!/^[0-9]{1,10}$/.test(version) || Number(version) > 2147483646 ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) throw new Error('请提供有效的草稿版本和请求编号。');
    result = await runAccountApplication('save_application_draft', {
      eventId, expectedVersion: Number(version), requestId, patch: await readPatch(filename),
    });
  } else {
    throw new Error('用法：applications [list [赛事ID] | workspace | draft <赛事ID> | save <赛事ID> <版本> <请求编号> <字段JSON文件>]');
  }
  console.log(JSON.stringify(result, null, 2));
}
