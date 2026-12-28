import { FormattedString, fmt } from "@grammyjs/parse-mode";

export type FormattedEntityType = "bold" | "italic" | "code";

export interface FormattedEntity {
  type: FormattedEntityType;
  offset: number;
  length: number;
}

export interface MessagePayload {
  text: string;
  entities?: FormattedEntity[];
}

export { fmt };

export const plain = (text: string): FormattedString => {
  return new FormattedString(text);
};

export const bold = (text: string): FormattedString => {
  return FormattedString.bold(text);
};

export const italic = (text: string): FormattedString => {
  return FormattedString.italic(text);
};

export const code = (text: string): FormattedString => {
  return FormattedString.code(text);
};

const isFormattedEntityType = (value: string): value is FormattedEntityType => {
  return value === "bold" || value === "italic" || value === "code";
};

export const toPayload = (formatted: FormattedString): MessagePayload => {
  const entities: FormattedEntity[] = [];

  for (const entity of formatted.entities) {
    if (isFormattedEntityType(entity.type)) {
      entities.push({
        type: entity.type,
        offset: entity.offset,
        length: entity.length,
      });
    }
  }

  if (entities.length === 0) {
    return { text: formatted.text };
  }

  return { text: formatted.text, entities };
};

export const normalizePayload = (value: string | MessagePayload): MessagePayload => {
  if (typeof value === "string") {
    return { text: value };
  }

  return value;
};

export const joinLines = (
  items: readonly (FormattedString | undefined)[],
  separator = "\n",
): FormattedString => {
  const defined = items.filter((item): item is FormattedString => {
    return item !== undefined;
  });

  if (defined.length === 0) {
    return plain("");
  }

  const sep = plain(separator);
  let result = defined[0] ?? plain("");

  for (let i = 1; i < defined.length; i++) {
    const item = defined[i];
    if (item) {
      result = result.concat(sep, item);
    }
  }

  return result;
};

export const joinSections = (items: readonly (FormattedString | undefined)[]): FormattedString => {
  return joinLines(items, "\n\n");
};
