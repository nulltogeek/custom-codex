import chat from "../android/src/main/res/drawable-nodpi/composer_chat.png";
import project from "../android/src/main/res/drawable-nodpi/composer_project.png";
import code from "../android/src/main/res/drawable-nodpi/composer_code.png";
import artifacts from "../android/src/main/res/drawable-nodpi/composer_artifacts.png";
import search from "../android/src/main/res/drawable-nodpi/composer_search.png";
import inbox from "../android/src/main/res/drawable-nodpi/composer_inbox.png";
import download from "../android/src/main/res/drawable-nodpi/composer_download.png";
import shield from "../android/src/main/res/drawable-nodpi/composer_shield.png";
import plus from "../android/src/main/res/drawable-nodpi/composer_plus.png";
import up from "../android/src/main/res/drawable-nodpi/composer_up.png";
import mic from "../android/src/main/res/drawable-nodpi/composer_mic.png";
import wave from "../android/src/main/res/drawable-nodpi/composer_wave.png";
import options from "../android/src/main/res/drawable-nodpi/composer_options.png";
import files from "../android/src/main/res/drawable-nodpi/composer_files.png";
import gallery from "../android/src/main/res/drawable-nodpi/composer_gallery.png";
import camera from "../android/src/main/res/drawable-nodpi/composer_camera.png";
import clipboard from "../android/src/main/res/drawable-nodpi/composer_clipboard.png";

import copy from "../android/src/main/res/drawable-nodpi/composer_copy.png";

import trash from "../android/src/main/res/drawable-nodpi/composer_trash.png";

const icons = { chat, project, code, artifacts, search, inbox, download, trash, copy, shield, plus, up, mic, wave, options, files, gallery, camera, clipboard };
export const composerIcon = name => ({ uri: icons[name] });
