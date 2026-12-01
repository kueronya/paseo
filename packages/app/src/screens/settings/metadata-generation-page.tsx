import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProvider, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { findModelByReference } from "@/provider-selection/model-catalog";
import { resolveDefaultModel } from "@/provider-selection/resolve-agent-form";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";

const METADATA_GENERATION_DOCS_URL = "https://paseo.sh/docs/metadata-generation";
type SelectionMode = "automatic" | "preferred";
type MetadataProviders = MutableDaemonConfig["metadataGeneration"]["providers"];

function MetadataInstructionsSheet({
  initialInstructions,
  patchConfig,
  onClose,
}: {
  initialInstructions: string;
  patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initialInstructions);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.metadataGeneration.instructions"),
      subtitle: (
        <Text style={styles.sheetSubtitle}>
          {t("settings.metadataGeneration.instructionsHint")}
        </Text>
      ),
    }),
    [t],
  );

  const normalizedDraft = draft.trim();
  const canSave = normalizedDraft !== initialInstructions && !isSaving;

  const handleChangeText = useCallback((nextText: string) => {
    setDraft(nextText);
    setError(null);
  }, []);

  const handleClose = useCallback(() => {
    if (isSaving) return;
    onClose();
  }, [isSaving, onClose]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setError(null);
    try {
      const updated = await patchConfig({
        metadataGeneration: { instructions: normalizedDraft },
      });
      if (!updated) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  }, [normalizedDraft, onClose, patchConfig, t]);

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={handleClose}
      testID="metadata-generation-instructions-sheet"
      desktopMaxWidth={560}
    >
      <FormTextInput
        initialValue={initialInstructions}
        onChangeText={handleChangeText}
        placeholder={t("settings.metadataGeneration.instructionsPlaceholder")}
        accessibilityLabel={t("settings.metadataGeneration.instructions")}
        multiline
        numberOfLines={4}
        textAlignVertical="top"
        autoFocus
        editable={!isSaving}
        invalid={error !== null}
        style={styles.instructionsInput}
        testID="metadata-generation-instructions-input"
      />
      {error ? (
        <Text
          accessibilityRole="alert"
          style={settingsStyles.rowError}
          testID="metadata-generation-instructions-error"
        >
          {error}
        </Text>
      ) : null}
      <View style={styles.sheetActions}>
        <Button variant="ghost" onPress={handleClose} disabled={isSaving}>
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="default"
          onPress={handleSave}
          disabled={!canSave}
          loading={isSaving}
          testID="metadata-generation-instructions-save"
        >
          {t("common.actions.save")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

function MetadataInstructionsRow({
  savedInstructions,
  patchConfig,
}: {
  savedInstructions: string;
  patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);
  const summary = savedInstructions ? savedInstructions.replace(/\s+/g, " ") : undefined;

  const handleOpen = useCallback(() => setIsEditing(true), []);
  const handleClose = useCallback(() => setIsEditing(false), []);

  return (
    <>
      <SettingsDetailRow
        label={t("settings.metadataGeneration.instructions")}
        hint={t("settings.metadataGeneration.instructionsHint")}
        summary={summary}
        onPress={handleOpen}
        testID="metadata-generation-instructions-row"
      />
      {isEditing ? (
        <MetadataInstructionsSheet
          initialInstructions={savedInstructions}
          patchConfig={patchConfig}
          onClose={handleClose}
        />
      ) : null}
    </>
  );
}

function MetadataReasoningRow({
  entries,
  configuredProviders,
  saveProviders,
  disabled,
}: {
  entries: ProviderSnapshotEntry[] | undefined;
  configuredProviders: MetadataProviders;
  saveProviders: (providers: MetadataProviders) => Promise<void>;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const configuredProvider = configuredProviders[0];
  const models =
    entries?.find((entry) => entry.provider === configuredProvider?.provider)?.models ?? null;
  const selectedModel = configuredProvider?.model
    ? findModelByReference(models, configuredProvider.model)
    : resolveDefaultModel(models);
  const thinkingOptions = selectedModel?.thinkingOptions ?? [];
  const changeEffort = useCallback(
    (thinkingOptionId: string) => {
      const updated = { ...configuredProvider, thinkingOptionId: thinkingOptionId || undefined };
      void saveProviders([updated, ...configuredProviders.slice(1)]);
    },
    [configuredProvider, configuredProviders, saveProviders],
  );

  if (!thinkingOptions.length) return null;
  const options = [
    { value: "", label: t("settings.metadataGeneration.providerDefault") },
    ...thinkingOptions.map((option) => ({
      value: option.id,
      label: formatThinkingOptionLabel(option),
    })),
  ];
  return (
    <View style={settingsStyles.rowBorder}>
      <SettingsSelect
        label={t("settings.metadataGeneration.reasoningEffort")}
        hint={t("settings.metadataGeneration.reasoningEffortHint")}
        value={configuredProvider.thinkingOptionId ?? ""}
        options={options}
        disabled={disabled}
        onValueChange={changeEffort}
      />
    </View>
  );
}

function MetadataModelSelectionRows({
  serverId,
  configuredProviders,
  patchConfig,
}: {
  serverId: string;
  configuredProviders: MetadataProviders;
  patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const snapshot = useProvidersSnapshot(serverId);
  const configuredProvider = configuredProviders[0] ?? null;
  const providers = useMemo(
    () =>
      buildSelectableProviderSelectorProviders(snapshot.entries, {
        selectedProvider: configuredProvider?.provider ?? null,
      }),
    [configuredProvider?.provider, snapshot.entries],
  );
  const savedMode: SelectionMode = configuredProvider ? "preferred" : "automatic";
  const [draftMode, setDraftMode] = useState<SelectionMode | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mode = draftMode ?? savedMode;

  useEffect(() => {
    setDraftMode(null);
  }, [configuredProvider?.model, configuredProvider?.provider]);

  const modeOptions = useMemo(
    () => [
      {
        value: "automatic" as const,
        label: t("settings.metadataGeneration.automatic"),
        disabled: isSaving,
      },
      {
        value: "preferred" as const,
        label: t("settings.metadataGeneration.preferred"),
        disabled: isSaving,
      },
    ],
    [isSaving, t],
  );

  const saveProviders = useCallback(
    async (providersPatch: MetadataProviders) => {
      setIsSaving(true);
      setSaveError(null);
      try {
        const updated = await patchConfig({ metadataGeneration: { providers: providersPatch } });
        if (!updated) throw new Error(t("workspace.terminal.hostDisconnected"));
      } catch (error) {
        setDraftMode(null);
        setSaveError(error instanceof Error ? error.message : String(error));
      } finally {
        setIsSaving(false);
      }
    },
    [patchConfig, t],
  );

  const handleModeChange = useCallback(
    (next: SelectionMode) => {
      setDraftMode(next);
      if (next === "automatic") {
        void saveProviders([]);
      }
    },
    [saveProviders],
  );

  const handleModelSelect = useCallback(
    (provider: AgentProvider, model: string) => {
      setDraftMode("preferred");
      if (configuredProvider?.provider === provider && (configuredProvider.model ?? "") === model)
        return;
      void saveProviders([
        { provider, ...(model ? { model } : {}) },
        ...configuredProviders.slice(1),
      ]);
    },
    [configuredProvider, configuredProviders, saveProviders],
  );

  const handleSelectorOpen = useCallback(() => {
    snapshot.refetchIfStale(configuredProvider?.provider);
  }, [configuredProvider?.provider, snapshot]);
  const handleRetryProvider = useCallback(
    (provider: AgentProvider) => snapshot.refresh([provider]),
    [snapshot],
  );

  return (
    <>
      <SettingsRow
        label={t("settings.metadataGeneration.selection")}
        error={saveError ?? undefined}
        hint={
          mode === "automatic"
            ? t("settings.metadataGeneration.automaticHint")
            : t("settings.metadataGeneration.preferredHint")
        }
      >
        <SegmentedControl
          options={modeOptions}
          value={mode}
          onValueChange={handleModeChange}
          testID="metadata-generation-mode"
        />
      </SettingsRow>
      {mode === "preferred" ? (
        <View style={settingsStyles.rowBorder}>
          <SettingsRow
            label={t("settings.metadataGeneration.model")}
            hint={t("settings.metadataGeneration.modelHint")}
          >
            <CombinedModelSelector
              providers={providers}
              selectedProvider={configuredProvider?.provider ?? ""}
              selectedModel={configuredProvider?.model ?? ""}
              onSelect={handleModelSelect}
              isLoading={snapshot.isLoading || snapshot.isFetching}
              onOpen={handleSelectorOpen}
              onRetryProvider={handleRetryProvider}
              isRetryingProvider={snapshot.isRefreshing}
              disabled={isSaving}
              serverId={serverId}
              desktopPlacement="bottom-start"
            />
          </SettingsRow>
          <MetadataReasoningRow
            entries={snapshot.entries}
            configuredProviders={configuredProviders}
            saveProviders={saveProviders}
            disabled={isSaving}
          />
        </View>
      ) : null}
    </>
  );
}

export function MetadataGenerationPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { config, isLoading: isConfigLoading, patchConfig } = useDaemonConfig(serverId);
  // COMPAT(metadataGenerationInstructions): added in v0.18.0, remove gate after 2027-06-01.
  const supportsInstructions = useHostFeature(serverId, "metadataGenerationInstructions");
  const docsLink = useMemo(
    () => ({ href: METADATA_GENERATION_DOCS_URL, label: t("settings.metadataGeneration.docs") }),
    [t],
  );

  if (isConfigLoading || !config) {
    return (
      <View style={styles.loading}>
        <LoadingSpinner size="large" color={styles.spinnerColor.color} />
      </View>
    );
  }

  return (
    <SettingsSection
      title={t("settings.metadataGeneration.title")}
      info={t("settings.metadataGeneration.description")}
      link={docsLink}
      testID="metadata-generation-settings"
    >
      <SettingsCard key={serverId}>
        <MetadataModelSelectionRows
          serverId={serverId}
          configuredProviders={config.metadataGeneration.providers}
          patchConfig={patchConfig}
        />
        {supportsInstructions ? (
          <MetadataInstructionsRow
            savedInstructions={config.metadataGeneration.instructions ?? ""}
            patchConfig={patchConfig}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  loading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 180,
  },
  spinnerColor: {
    color: theme.colors.foregroundMuted,
  },
  sheetSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  instructionsInput: {
    minHeight: 112,
  },
  sheetActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
