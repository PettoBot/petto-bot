const database = require('./database');

function normalizeName(name) {
  const raw = String(name ?? '').trim();
  if (/^card:/i.test(raw)) {
    const cardName = raw.slice(5).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    return cardName ? `card:${cardName}` : '';
  }
  return raw.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

async function getTemplate(guildId, name) {
  const normalized = normalizeName(name);
  if (!normalized) return null;
  if (normalized.startsWith('card:')) {
    const cardName = normalized.slice(5);
    return {
      guild_id: guildId,
      name: normalized,
      data: { content: '', embeds: [], buttons: [], card: { name: cardName, placement: 'attachment' } },
    };
  }
  const { data, error } = await database
    .from('embed_templates')
    .select('*')
    .eq('guild_id', guildId)
    .eq('name', normalized)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/** Creates or fully replaces a template's `data` blob. */
async function upsertTemplate(guildId, name, data) {
  const { data: row, error } = await database
    .from('embed_templates')
    .upsert({ guild_id: guildId, name: normalizeName(name), data, updated_at: new Date().toISOString() }, { onConflict: 'guild_id,name' })
    .select('*')
    .single();

  if (error) throw error;
  return row;
}

async function deleteTemplate(guildId, name) {
  const { data, error } = await database.from('embed_templates').delete().eq('guild_id', guildId).eq('name', normalizeName(name)).select('name');
  if (error) throw error;
  return data.length > 0;
}

async function listTemplates(guildId) {
  const { data, error } = await database.from('embed_templates').select('name, data').eq('guild_id', guildId).order('name', { ascending: true });
  if (error) throw error;
  return data;
}

module.exports = { normalizeName, getTemplate, upsertTemplate, deleteTemplate, listTemplates };
