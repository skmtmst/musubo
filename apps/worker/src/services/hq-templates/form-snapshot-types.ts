export type BookingResource={id:string;name:string;accountId:string;active:number;deleted:string|null};

export type FormSnapshot = {
    seatStores?:Array<{id:string;accountId:string;status:string;updated:string|null}>;
    seatCourses?:Array<{id:string;storeId:string;name:string;status:string;updated:string|null}>;
    bookingMenus: BookingResource[]; bookingStaff: BookingResource[];
    account: {
        id: string;
        tenant: string | null;
        active: number;
        archived: string | null;
        liff: string | null;
    } | null;
    forms: {
        id: string;
        name: string;
        status: string;
        content_revision: number;
        owners: string[];
    }[];
    tags: {
        id: string;
        name: string;
        version: number;
        updated_at: string | null;
        status: string;
    }[];
    scenarios: {
        id: string;
        name: string;
        updated_at: string | null;
    }[];
    templates: {
        id: string;
        name: string;
        updated_at: string | null;
        draft_revision: number;
        published_version: number;
    }[];
    friendFields?: {
        id: string;
        name: string;
        field_key: string;
        type: string;
        options_json: string | null;
        default_value: string | null;
        source: string | null;
        ec_field_path: string | null;
        ec_is_master: number;
        is_personal: number;
        is_starred: number;
        display_order: number;
        folder_id: string | null;
        status: string;
        version: number;
        updated_at: string | null;
        line_account_id: string | null;
    }[];
    friendFieldFolders?: {
        id: string;
        name: string;
        parent_id: string | null;
        color: string | null;
        updated_at: string | null;
    }[];
};
