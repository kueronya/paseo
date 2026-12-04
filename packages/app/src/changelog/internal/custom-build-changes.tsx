import buildHistory from "@/changelog/custom-build-history.json";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { formatChangelogDate } from "./parse-changelog";

interface CustomBuildChange {
  commit: string;
  date: string;
  branch: string | null;
  summary: string;
}

const changes: CustomBuildChange[] = buildHistory;
export const hasCustomBuildChanges = changes.length > 0;
const pageSize = 20;

export function CustomBuildChanges({ search }: { search: string }) {
  const { t } = useTranslation();
  const [count, setCount] = useState(pageSize);
  const showMore = useCallback(() => setCount((current) => current + pageSize), []);
  const query = search.trim().toLowerCase();
  const matches = query
    ? changes.filter((change) =>
        [change.branch, change.summary, change.commit, change.date].some((field) =>
          field?.toLowerCase().includes(query),
        ),
      )
    : changes;

  return (
    <View style={styles.list}>
      {matches.slice(0, count).map((change) => (
        <View key={`${change.commit}:${change.branch}`} style={styles.entry}>
          <Text selectable style={styles.summary}>
            {change.summary}
          </Text>
          {change.branch ? (
            <Text selectable style={styles.branch}>
              {change.branch}
            </Text>
          ) : null}
          <Text selectable style={styles.metadata}>
            {formatChangelogDate(change.date)} · {change.commit.slice(0, 9)}
          </Text>
        </View>
      ))}
      {matches.length === 0 ? (
        <Text style={styles.metadata}>{t("common.empty.noResults")}</Text>
      ) : null}
      {matches.length > count ? (
        <Button variant="ghost" onPress={showMore}>
          {t("changelog.showMore")}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { gap: theme.spacing[4] },
  entry: { gap: theme.spacing[1] },
  summary: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  branch: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  metadata: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
