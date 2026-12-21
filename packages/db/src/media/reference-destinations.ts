/** 旧URL一括差替えで書いてよい表・列。未知の識別子をSQLへ入れない。 */
export const mediaReplacementDestinations:Record<string,readonly string[]>={
 templates:['message_content'],broadcasts:['message_content','message_bubbles_json'],
 rich_menu_pages:['image_r2_key'],scenario_steps:['message_content','message_bubbles_json'],
 nen_columns:['image_url'],events:['image_url','og_image_url'],
};
export function assertMediaReplacementDestination(table:string,column:string):void{
 if(!mediaReplacementDestinations[table]?.includes(column))throw new Error('media_reference_unsupported');
}
