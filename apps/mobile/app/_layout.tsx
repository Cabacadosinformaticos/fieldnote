import {
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from '@expo-google-fonts/manrope';
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono';
import { useFonts } from 'expo-font';
import { Stack, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { AppState, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { hideTopBanner, TopBannerProvider } from '@/components/TopBanner';
import { startNotifications } from '@/notifications';
import { syncLocalPlan } from '@/notifications/localPlan';
import { JoinProvider } from '@/state/join';
import { StudyFocusProvider } from '@/state/studyFocus';
import { colors } from '@/theme';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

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

  useEffect(() => {
    if (fontsLoaded || fontError) {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded, fontError]);

  // Registered here, not in Today, so a response that launches the app is caught even while the
  // first route is still deciding where to go.
  useEffect(() => {
    startNotifications();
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

  useEffect(() => {
    hideTopBanner();
  }, [pathname]);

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

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
