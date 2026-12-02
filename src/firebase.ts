import { initializeApp } from "firebase/app";
import { GoogleAuthProvider, getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
    apiKey: "AIzaSyBz3ZfZAYgiOIIBEphycSRzP04e1l31BGk",
    authDomain: "ppypts-e4f80.firebaseapp.com",
    projectId: "ppypts-e4f80",
    storageBucket: "ppypts-e4f80.firebasestorage.app",
    messagingSenderId: "199023233704",
    appId: "1:199023233704:web:8fb42d91198fd0271c909d",
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
