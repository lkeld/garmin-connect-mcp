using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using GarminConnectMCP.Core.ViewModels;

namespace GarminConnectMCP.Views.Onboarding;

/// <summary>
/// Sign-in step. PasswordBox cannot be data-bound, so the password is copied into the view-model on
/// every change and the box is cleared whenever the view-model clears it (after each attempt).
/// </summary>
public partial class SignInPage : UserControl
{
    private SignInViewModel? _viewModel;

    public SignInPage()
    {
        InitializeComponent();
        DataContextChanged += (_, _) => Attach(DataContext as SignInViewModel);
        Unloaded += (_, _) => Attach(null);
        Loaded += (_, _) => Attach(DataContext as SignInViewModel);
    }

    private void Attach(SignInViewModel? viewModel)
    {
        if (ReferenceEquals(_viewModel, viewModel)) return;
        if (_viewModel is not null) _viewModel.PropertyChanged -= OnViewModelChanged;
        _viewModel = viewModel;
        if (_viewModel is not null) _viewModel.PropertyChanged += OnViewModelChanged;
    }

    private void OnPasswordChanged(object sender, RoutedEventArgs e)
    {
        if (_viewModel is not null && _viewModel.Password != PasswordInput.Password) _viewModel.Password = PasswordInput.Password;
    }

    private void OnViewModelChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (_viewModel is null) return;
        switch (e.PropertyName)
        {
            case nameof(SignInViewModel.Password) when _viewModel.Password.Length == 0 && PasswordInput.Password.Length > 0:
                PasswordInput.Clear();
                break;
            case nameof(SignInViewModel.Stage):
                FocusForStage(_viewModel.Stage);
                break;
        }
    }

    /// <summary>Puts the keyboard where the person needs to type next.</summary>
    private void FocusForStage(SignInStage stage)
    {
        Dispatcher.InvokeAsync(() =>
        {
            switch (stage)
            {
                case SignInStage.Password:
                    if (string.IsNullOrWhiteSpace(EmailBox.Text)) EmailBox.Focus();
                    else PasswordInput.Focus();
                    break;
                case SignInStage.Mfa:
                    CodeBox.Focus();
                    break;
            }
        }, DispatcherPriority.Input);
    }
}
