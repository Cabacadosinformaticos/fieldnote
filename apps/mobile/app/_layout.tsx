// Root Expo Router layout: loads fonts, keeps splash screen up, and wires global providers
// and notification listeners for the whole app.
import {
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from '@expo-google-fonts/manrope';
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono';
import { useFonts } from 'expo-font';
import { Stack, usePathname, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { Button } from '@/components/Button';
import { hideTopBanner, TopBannerProvider } from '@/components/TopBanner';
import { startTeamSync } from '@/diary';
import { startNotifications } from '@/notifications';
import { syncLocalPlan } from '@/notifications/localPlan';
import { startQueue } from '@/queue';
import { JoinProvider } from '@/state/join';
import { StudyFocusProvider } from '@/state/studyFocus';
import { tm } from '@/i18n/tm';
import { colors, fonts, spacing } from '@/theme';

// Keep the native splash screen visible until Manrope and JetBrains Mono finish loading.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

// Root shell wrapping navigation with gesture, join-flow, study-focus, and banner context.
export default function RootLayout() {
  const pathname = usePathname();
  const [fontsLoaded, fontError] = useFonts({
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
    Manrope_800ExtraBold,
    JetBrainsMono_500Medium,
  });

  // Dismiss the splash once fonts load or fail so a font error never traps the user on boot.
  useEffect(() => {
    if (fontsLoaded || fontError) {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded, fontError]);

  // Registered here, not in Today, so a response that launches the app is caught even while the
  // first route is still deciding where to go.
  useEffect(() => {
    startNotifications();
    startQueue();
    startTeamSync();
    void syncLocalPlan();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncLocalPlan();
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);

  // Clear any transient top banner whenever the user moves to a different route.
  useEffect(() => {
    hideTopBanner();
  }, [pathname]);

  // Return null until font loading settles; the splash screen covers this frame.
  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <GestureHandlerRootView style={styles.root}>
      <JoinProvider>
        <StudyFocusProvider>
          <TopBannerProvider>
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: colors.background },
              }}
            />
          </TopBannerProvider>
        </StudyFocusProvider>
      </JoinProvider>
    </GestureHandlerRootView>
  );
}

// Root error boundary shown instead of the default English expo-router error screen.
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <View style={styles.errorRoot}>
      <Text style={styles.errorTitle}>{tm('error.title')}</Text>
      <Button
        label={tm('error.retry')}
        onPress={() => {
          void retry();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  errorRoot: {
    flex: 1,
    justifyContent: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.background,
  },
  errorTitle: {
    fontFamily: fonts.bold,
    fontSize: 17,
    lineHeight: 24,
    textAlign: 'center',
    color: colors.text,
  },
});
