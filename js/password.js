/* V4.2.2 — Đổi mật khẩu cá nhân qua Firebase Authentication.
 * Độc lập với logic dữ liệu, phân quyền, GPMB/TĐC và Ban Quản lý phía Bắc.
 * Không lưu, ghi log hoặc chuyển tiếp mật khẩu đến Firestore.
 */
import {auth} from './firebase.js';
import {
  onAuthStateChanged,EmailAuthProvider,reauthenticateWithCredential,updatePassword
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';

const dialog=document.getElementById('password-dialog');
const form=document.getElementById('change-password-form');
const openButton=document.getElementById('change-password-btn');
const cancelButton=document.getElementById('password-cancel');
const submitButton=document.getElementById('password-submit');
const errorBox=document.getElementById('password-form-error');
const accountLabel=document.getElementById('password-account-email');
let isSaving=false;
let successTimer=null;

function showError(message){
  errorBox.textContent=message;
  errorBox.hidden=!message;
}
function authErrorMessage(error){
  switch(error?.code){
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
      return 'Mật khẩu hiện tại không đúng. Vui lòng kiểm tra và nhập lại.';
    case 'auth/too-many-requests':
      return 'Có quá nhiều lần thử không thành công. Vui lòng thử lại sau.';
    case 'auth/network-request-failed':
      return 'Không có kết nối Internet. Vui lòng kiểm tra mạng và thử lại.';
    case 'auth/weak-password':
    case 'auth/password-does-not-meet-requirements':
      return 'Mật khẩu mới chưa đủ mạnh. Vui lòng chọn mật khẩu khác.';
    case 'auth/requires-recent-login':
      return 'Phiên xác thực đã hết hiệu lực. Vui lòng đăng xuất, đăng nhập lại rồi thực hiện.';
    case 'auth/user-disabled':
    case 'auth/user-token-expired':
    case 'auth/user-not-found':
      return 'Tài khoản hoặc phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.';
    default:
      return 'Không thể đổi mật khẩu. Vui lòng kiểm tra lại thông tin hoặc liên hệ quản trị viên.';
  }
}
function clearForm(){
  form.reset();
  showError('');
  form.querySelectorAll('[data-pw-toggle]').forEach(button=>{
    const input=document.getElementById(button.dataset.pwToggle);
    input.type='password';
    button.textContent='Hiện';
    button.setAttribute('aria-label',`Hiện mật khẩu ${input.id==='pw-current'?'hiện tại':input.id==='pw-new'?'mới':'xác nhận'}`);
  });
}
function setBusy(busy){
  isSaving=busy;
  submitButton.disabled=busy;
  cancelButton.disabled=busy;
  openButton.disabled=busy;
  for(const control of form.querySelectorAll('input,[data-pw-toggle]'))control.disabled=busy;
  submitButton.textContent=busy?'Đang cập nhật…':'Cập nhật mật khẩu';
}
function showSuccess(message){
  // Dùng vùng thông báo chuẩn của website. Chỉ chèn textContent để tránh XSS.
  const toast=document.getElementById('toast');
  if(!toast)return;
  const icon=document.createElement('span');
  icon.className='toast-icon';icon.setAttribute('aria-hidden','true');icon.textContent='✓';
  const text=document.createElement('span');
  text.className='toast-copy';text.textContent=message;
  const dismiss=document.createElement('button');
  dismiss.className='toast-dismiss';dismiss.type='button';
  dismiss.setAttribute('aria-label','Đóng thông báo');dismiss.textContent='×';
  toast.replaceChildren(icon,text,dismiss);
  toast.dataset.tone='success';toast.setAttribute('role','status');
  toast.classList.add('show');
  clearTimeout(successTimer);
  successTimer=setTimeout(()=>toast.classList.remove('show'),6000);
}

openButton.addEventListener('click',()=>{
  const user=auth.currentUser;
  if(!user||!user.email)return;
  if(isSaving||dialog.open)return;
  clearForm();
  accountLabel.textContent=user.email;
  dialog.showModal();
  form.querySelector('#pw-current').focus();
});
cancelButton.addEventListener('click',()=>{if(!isSaving)dialog.close();});
dialog.addEventListener('cancel',event=>{if(isSaving)event.preventDefault();});
dialog.addEventListener('close',()=>{if(!isSaving)clearForm();});
form.querySelectorAll('[data-pw-toggle]').forEach(button=>{
  button.addEventListener('click',()=>{
    if(isSaving)return;
    const input=document.getElementById(button.dataset.pwToggle);
    const hidden=input.type==='password';
    input.type=hidden?'text':'password';
    button.textContent=hidden?'Ẩn':'Hiện';
    button.setAttribute('aria-label',`${hidden?'Ẩn':'Hiện'} mật khẩu`);
  });
});
form.addEventListener('input',()=>showError(''));

form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(isSaving)return;
  const user=auth.currentUser;
  if(!user?.email){showError('Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.');return;}
  const current=form.elements.namedItem('currentPassword').value;
  const next=form.elements.namedItem('newPassword').value;
  const confirm=form.elements.namedItem('confirmPassword').value;
  if(!current){showError('Vui lòng nhập mật khẩu hiện tại.');return;}
  if(next.length<8||next.length>128){showError('Mật khẩu mới phải có từ 8 đến 128 ký tự.');return;}
  if(next===current){showError('Mật khẩu mới cần khác mật khẩu hiện tại.');return;}
  if(next!==confirm){showError('Hai lần nhập mật khẩu mới chưa trùng nhau.');return;}
  const uid=user.uid;
  setBusy(true);
  try{
    // Xác thực lại bằng mật khẩu đang sử dụng trước khi đổi mật khẩu.
    const credential=EmailAuthProvider.credential(user.email,current);
    await reauthenticateWithCredential(user,credential);
    if(auth.currentUser?.uid!==uid)throw new Error('SESSION_CHANGED');
    await updatePassword(user,next);
    dialog.close();
    showSuccess('Đổi mật khẩu thành công. Từ lần đăng nhập tiếp theo, hãy sử dụng mật khẩu mới.');
  }catch(error){
    showError(error?.message==='SESSION_CHANGED'?'Tài khoản đăng nhập đã thay đổi. Vui lòng thực hiện lại.':authErrorMessage(error));
  }finally{
    setBusy(false);
    if(!dialog.open)clearForm();
  }
});

// Hiển thị cho mọi tài khoản đang đăng nhập, không phân biệt admin/xã/Ban.
onAuthStateChanged(auth,user=>{
  openButton.hidden=!user;
  if(!user&&!isSaving&&dialog.open)dialog.close();
});
