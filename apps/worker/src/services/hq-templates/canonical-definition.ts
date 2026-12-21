import { StampError } from '../visit-stamps.js';
import { validateHqReferenceSources } from '../../features/interpolation/index.js';
import { isCatalogType, parseCatalogDefinition } from './catalog.js';
import { isDeliveryType, parseDeliveryDefinition } from './delivery.js';
import { parseFriendFieldDefinition, parseMarkDefinition } from './friend-attributes.js';
import { parseScenarioDefinition } from './scenario.js';
import { type HqTemplateType } from '@line-crm/db';
import { type HqTemplateAuthority } from './contract.js';
import { HqTemplateError, parseTagDefinition } from './tag.js';
import { parseMessageTemplateDefinition } from './template.js';
import { FormTemplateError, hqFormFriendFieldIds, parseFormTemplateDefinition } from './form.js';
import { HqFormFieldReferenceError, loadHqFormFriendFields } from './form-friend-fields.js';
import { parseRichMenuTemplateDefinition } from './rich-menu.js';

export async function canonicalDefinition(db:D1Database,type: HqTemplateType, value: unknown, authority: HqTemplateAuthority): Promise<unknown> {
  if(isCatalogType(type)) return parseCatalogDefinition(type,value);
  try {
    if(isDeliveryType(type)) {const definition=await parseDeliveryDefinition(db,type,value);await validateHqReferenceSources(db,authority.tenantId,definition,definition.interpolationMappings);return definition;}
    if (type === 'scenario') {const definition=parseScenarioDefinition(value);await validateHqReferenceSources(db,authority.tenantId,definition,definition.interpolationMappings);return definition;}
    if (type === 'tag') return parseTagDefinition(value);
    if (type === 'friend_field') return parseFriendFieldDefinition(value);
    if (type === 'mark') return parseMarkDefinition(value);
    if (type === 'template') {const definition=parseMessageTemplateDefinition(value);await validateHqReferenceSources(db,authority.tenantId,definition,definition.interpolationMappings);return definition;}
    const input = { templateVersionId: 'validation', definitionJson: JSON.stringify(value) };
    if (type === 'rich_menu') return parseRichMenuTemplateDefinition(input, authority.tenantId);
    const parsed = parseFormTemplateDefinition(input);
    const friendFieldIds = hqFormFriendFieldIds(parsed);
    if (friendFieldIds.length) await loadHqFormFriendFields(db, authority.tenantId, friendFieldIds);
    return parsed;
  } catch (error) {
    if(error instanceof StampError)throw new HqTemplateError('REFERENCE_UNAVAILABLE',error.status===409?409:422);
    if (error instanceof HqFormFieldReferenceError && error.code === 'REFERENCE_UNAVAILABLE') throw new HqTemplateError('REFERENCE_UNAVAILABLE', 422);
    if (error instanceof FormTemplateError && error.code === 'REFERENCE_UNAVAILABLE') throw new HqTemplateError('REFERENCE_UNAVAILABLE', 422);
    if (error instanceof HqTemplateError) throw error;
    throw new HqTemplateError('INVALID_DEFINITION');
  }
}
