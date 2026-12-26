import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { RouteReuseStrategy } from '@angular/router';
import {
	IonicRouteStrategy, provideIonicAngular, Platform,
	IonApp,
	IonButton,
	IonButtons,
	IonCheckbox,
	IonCol,
	IonContent,
	IonFooter,
	IonGrid,
	IonHeader,
	IonIcon,
	IonInput,
	IonItem,
	IonLabel,
	IonList,
	IonListHeader,
	IonMenu,
	IonMenuButton,
	IonMenuToggle,
	IonRange,
	IonRouterOutlet,
	IonRow,
	IonSelect,
	IonSelectOption,
	IonSpinner,
	IonTitle,
	IonToolbar,
	IonRouterLink,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
	homeOutline,
	homeSharp,
	optionsOutline,
	optionsSharp,
	settingsOutline,
	settingsSharp,
	volumeHighOutline,
	volumeHighSharp,
	volumeMuteOutline,
	volumeMediumOutline,
	micCircleOutline,
	micOffCircleOutline,
	refreshOutline,
	closeCircleOutline,
	radioOutline,
} from 'ionicons/icons';
import { AppComponent } from './app.component';
import { AppRoutingModule } from './app-routing.module';
import { IonicStorageModule } from '@ionic/storage-angular';
import { ServiceWorkerModule } from '@angular/service-worker';
import { environment } from '../environments/environment';
import { SettingsComponent } from './pages/settings/settings.component';
import { GameComponent } from './pages/game/game.component';
import { LobbySettingsComponent } from './pages/lobby-settings/lobby-settings.component';
import { AudioSettingsComponent } from './pages/audio-settings/audio-settings.component';
import { FormsModule } from '@angular/forms';
import { GlobalFooterComponent } from './compontents/global-footer/global-footer.component';
import { GlobalHeaderComponent } from './compontents/global-header/global-header.component';
import { AvatarComponent } from './compontents/avatar/avatar.component';
import { AndroidPermissions } from '@awesome-cordova-plugins/android-permissions/ngx';
import { BackgroundMode } from '@awesome-cordova-plugins/background-mode/ngx';
@NgModule({
	declarations: [
		AppComponent,
		GlobalFooterComponent,
		AvatarComponent,
		GlobalHeaderComponent,
		SettingsComponent,
		GameComponent,
		LobbySettingsComponent,
		AudioSettingsComponent,
	],
	imports: [
		BrowserModule,
		IonApp,
		IonButton,
		IonButtons,
		IonCheckbox,
		IonCol,
		IonContent,
		IonFooter,
		IonGrid,
		IonHeader,
		IonIcon,
		IonInput,
		IonItem,
		IonLabel,
		IonList,
		IonListHeader,
		IonMenu,
		IonMenuButton,
		IonMenuToggle,
		IonRange,
		IonRouterOutlet,
		IonRow,
		IonSelect,
		IonSelectOption,
		IonSpinner,
		IonTitle,
		IonToolbar,
		IonRouterLink,
		AppRoutingModule,
		IonicStorageModule.forRoot(),
		ServiceWorkerModule.register('ngsw-worker.js', { enabled: environment.production }),
		FormsModule,
	],
	providers: [
		provideIonicAngular(),
		BackgroundMode,
		AndroidPermissions,
		{ provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
		Platform,
	],
	bootstrap: [AppComponent],
})
export class AppModule {
	constructor() {
		addIcons({
			homeOutline,
			homeSharp,
			optionsOutline,
			optionsSharp,
			settingsOutline,
			settingsSharp,
			volumeHighOutline,
			volumeHighSharp,
			volumeMuteOutline,
			volumeMediumOutline,
			micCircleOutline,
			micOffCircleOutline,
			refreshOutline,
			closeCircleOutline,
			radioOutline,
		});
	}
}
