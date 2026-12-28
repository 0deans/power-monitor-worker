import { safeParse } from "valibot";
import {
  addressListSchema,
  addressOptionSchema,
  groupPayloadSchema,
  type AddressOption,
  type ResolvedAddress,
} from "./schemas.ts";
import { fetchJson, YASNO_BASE } from "./http.ts";
import type { OutageConfig } from "../config/env.ts";

const STREET_PREFIX_PATTERN =
  /^(?:вул\.?|вулиця|пл\.?|площа|просп\.?|пр-т\.?|проспект|бульв\.?|бульвар|пров\.?|провулок|наб\.?|набережна|узв\.?|узвіз)\s+/i;

const LOOKALIKE_MAP: readonly (readonly [RegExp, string])[] = [
  [/a/g, "а"],
  [/b/g, "в"],
  [/c/g, "с"],
  [/e/g, "е"],
  [/h/g, "н"],
  [/i/g, "і"],
  [/k/g, "к"],
  [/m/g, "м"],
  [/o/g, "о"],
  [/p/g, "р"],
  [/t/g, "т"],
  [/x/g, "х"],
];

const normalizeText = (value: string): string => {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
};

const stripStreetPrefix = (street: string): string => {
  return street.trim().replace(STREET_PREFIX_PATTERN, "").trim();
};

const transliterateLookalikes = (value: string): string => {
  let result = value;

  for (const [latin, cyrillic] of LOOKALIKE_MAP) {
    result = result.replace(latin, cyrillic);
  }

  return result;
};

const parseAddressOptions = (payload: unknown): AddressOption[] => {
  const list = safeParse(addressListSchema, payload);
  if (!list.success) {
    throw new Error("Expected address list array");
  }

  const options: AddressOption[] = [];

  for (const item of list.output) {
    const option = safeParse(addressOptionSchema, item);
    if (option.success) {
      options.push(option.output);
    }
  }

  return options;
};

const findMatchingOption = (
  options: readonly AddressOption[],
  target: string,
  allowLookalikes: boolean,
): AddressOption => {
  const normalizedTarget = normalizeText(target);
  const exact = options.find((item) => {
    return normalizeText(item.value) === normalizedTarget;
  });

  if (exact) {
    return exact;
  }

  if (allowLookalikes) {
    const mappedTarget = transliterateLookalikes(normalizedTarget);
    const lookalike = options.find((item) => {
      return transliterateLookalikes(normalizeText(item.value)) === mappedTarget;
    });

    if (lookalike) {
      return lookalike;
    }
  }

  if (options.length === 1 && options[0]) {
    const strippedCandidate = normalizeText(stripStreetPrefix(options[0].value));
    const strippedTarget = normalizeText(stripStreetPrefix(target));

    if (strippedCandidate === strippedTarget) {
      return options[0];
    }
  }

  throw new Error("Address entry not found or ambiguous");
};

const fetchAddressOptions = async (
  endpoint: string,
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<AddressOption[]> => {
  const query = new URLSearchParams(params).toString();
  const payload = await fetchJson(`${YASNO_BASE}/addresses/v2/${endpoint}?${query}`, fetchImpl);

  return parseAddressOptions(payload);
};

const findStreet = async (
  config: OutageConfig,
  fetchImpl: typeof fetch,
): Promise<AddressOption> => {
  const trimmedStreet = config.street.trim();
  let options = await fetchAddressOptions(
    "streets",
    { regionId: config.regionId, dsoId: config.dsoId, query: trimmedStreet },
    fetchImpl,
  );

  if (options.length === 0) {
    const stripped = stripStreetPrefix(config.street);

    if (stripped && stripped !== trimmedStreet) {
      options = await fetchAddressOptions(
        "streets",
        { regionId: config.regionId, dsoId: config.dsoId, query: stripped },
        fetchImpl,
      );
    }
  }

  return findMatchingOption(options, config.street, false);
};

const findHouse = async (
  config: OutageConfig,
  streetId: number,
  fetchImpl: typeof fetch,
): Promise<AddressOption> => {
  const trimmedHouse = config.house.trim();
  const digitsMatch = /^\d+/.exec(trimmedHouse);
  const query = digitsMatch ? digitsMatch[0] : trimmedHouse;

  const options = await fetchAddressOptions(
    "houses",
    {
      regionId: config.regionId,
      dsoId: config.dsoId,
      streetId: String(streetId),
      query,
    },
    fetchImpl,
  );

  return findMatchingOption(options, config.house, true);
};

export const resolveAddress = async (
  config: OutageConfig,
  nowMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedAddress> => {
  const street = await findStreet(config, fetchImpl);
  const house = await findHouse(config, street.id, fetchImpl);

  const query = new URLSearchParams({
    regionId: config.regionId,
    dsoId: config.dsoId,
    streetId: String(street.id),
    houseId: String(house.id),
  }).toString();

  const rawGroup = await fetchJson(`${YASNO_BASE}/addresses/v2/group?${query}`, fetchImpl);
  const group = safeParse(groupPayloadSchema, rawGroup);

  if (!group.success) {
    throw new Error("Invalid group payload");
  }

  return {
    groupKey: `${group.output.group}.${group.output.subgroup}`,
    streetId: street.id,
    houseId: house.id,
    resolvedAt: nowMs,
  };
};
