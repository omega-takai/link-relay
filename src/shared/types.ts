export type DestinationType = 'google_form' | 'webhook';

export interface ExtraField {
  key: string;
  value: string;
}

export interface Destination {
  id: string;
  name: string;
  type: DestinationType;
  enabled: boolean;
  viewformUrl?: string;
  endpointUrl: string;
  urlFieldKey: string;
  urlFieldLabel?: string;
  extraFields?: ExtraField[];
}

export interface Preferences {
  enablePageContext: boolean;
  showNotifications: boolean;
  stripTrackingParams: boolean;
}

export interface HistoryEntryInput {
  targetUrl: string;
  destinationId: string;
  destinationName: string;
  destinationType: DestinationType;
  ok: boolean;
  errorMessage: string;
}

export interface HistoryRecord extends HistoryEntryInput {
  id: string;
  timestamp: number;
}

export interface PrefilledEntry {
  key: string;
  value: string;
}

export interface NormalizedGoogleFormUrls {
  baseUrl: string;
  viewformUrl: string;
  formResponseUrl: string;
  prefilledEntries: PrefilledEntry[];
}

export interface DetectedFormField {
  entryKey: string;
  label: string;
  description: string;
  typeCode: number;
  typeName: string;
  required: boolean;
  options: string[];
}

export interface ParsedGoogleForm {
  title: string;
  description: string;
  formResponseUrl: string;
  fields: DetectedFormField[];
  recommendedUrlEntryKey: string;
}

export interface AnalyzedGoogleForm extends ParsedGoogleForm {
  viewformUrl: string;
}

export interface ShareUrlResult {
  ok: true;
  targetUrl: string;
  destinationName: string;
}

export type RuntimeMessage =
  | {
      type: 'SHARE_URL';
      destinationId: string;
      url: string;
    }
  | {
      type: 'REBUILD_MENUS';
    };

export type ShareUrlResponse =
  | {
      ok: true;
      result: ShareUrlResult;
    }
  | {
      ok: false;
      error: string;
    };
